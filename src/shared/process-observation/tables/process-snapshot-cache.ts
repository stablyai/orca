import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../concurrency/abort-signal-reason'
import {
  PROCESS_TABLE_SNAPSHOT_MAX_STALENESS_MS,
  ProcessTableCaptureError
} from './process-table-snapshot'

type Snapshot<T> = { value: T; capturedAtMs: number; completedAtMs: number }

const snapshotValue = <T>(snapshot: Snapshot<T>): T => snapshot.value

type ProcessTableCaptureMode = 'poll' | 'fresh' | 'after-boundary'

type ProcessTableSnapshotReaderDeps<T> = {
  /** `inputAt` takes the
   * time (in `now()`'s clock) of any input older than the capture itself, such as recovered argv. */
  runPs: (mode: ProcessTableCaptureMode, inputAt: (atMs: number) => void) => Promise<T>
  now: () => number
  ttlMs?: number
}

/** Build a process-table reader that coalesces concurrent and recent captures. */
export function createProcessTableSnapshotReader<T = string>(
  deps: ProcessTableSnapshotReaderDeps<T>
): {
  getSnapshot: () => Promise<T>
  getSnapshotWithAge: (
    afterMs?: number,
    signal?: AbortSignal
  ) => Promise<{ value: T; capturedAgeMs: number }>
  getFreshSnapshot: () => Promise<T>
  /** The cached or in-flight capture, without starting one. */
  peekSnapshot: () => Promise<T> | null
  /** A cached or in-flight capture begun at or after `afterMs`, without starting one. */
  peekSnapshotAfter: (afterMs: number) => Promise<T> | null
  reset: () => void
} {
  const ttlMs = deps.ttlMs ?? PROCESS_TABLE_SNAPSHOT_MAX_STALENESS_MS
  let cached: Snapshot<T> | null = null
  let expiryTimer: ReturnType<typeof setTimeout> | null = null
  let lastUsedMs = 0
  let inFlight: Promise<Snapshot<T>> | null = null
  let inFlightCapturedAtMs = 0
  let inFlightMode: ProcessTableCaptureMode | null = null
  let sequence = 0
  let freshQueued: { promise: Promise<Snapshot<T>>; startSequence: number | null } | null = null

  // Release rows and ps stdout once unused for the TTL; a cleanup batch still reading this capture keeps it.
  function armExpiry(next: Snapshot<T>, delayMs: number): void {
    expiryTimer = setTimeout(() => {
      expiryTimer = null
      if (cached !== next) {
        return
      }
      const remainingMs = ttlMs - (deps.now() - lastUsedMs)
      // Only a cleanup read since completion extends it, so an early fire never re-arms an unused capture;
      // a clock that moved backward reads as more than the TTL left and releases too.
      if (lastUsedMs > next.completedAtMs && remainingMs > 0 && remainingMs <= ttlMs) {
        armExpiry(next, remainingMs)
      } else {
        cached = null
      }
    }, delayMs)
    expiryTimer.unref?.()
  }

  async function runSnapshot(mode: ProcessTableCaptureMode = 'poll'): Promise<Snapshot<T>> {
    // Stamp evidence age at capture start (or its oldest input), TTL at completion: slow captures must remain old
    // yet still coalesce instead of spawning one whole-machine ps per caller on loaded hosts.
    let capturedAtMs = deps.now()
    inFlightCapturedAtMs = capturedAtMs
    inFlightMode = mode
    const promise = deps
      .runPs(mode, (atMs) => {
        capturedAtMs = Math.min(capturedAtMs, atMs)
        inFlightCapturedAtMs = capturedAtMs
      })
      .then((value): Snapshot<T> => ({ value, capturedAtMs, completedAtMs: deps.now() }))
    inFlight = promise
    try {
      const next = await promise
      cached = next
      lastUsedMs = next.completedAtMs
      clearTimeout(expiryTimer ?? undefined)
      expiryTimer = null
      if (ttlMs > 0 && Number.isFinite(ttlMs)) {
        armExpiry(next, ttlMs)
      }
      return next
    } finally {
      if (inFlight === promise) {
        inFlight = null
        inFlightMode = null
      }
    }
  }

  async function getSnapshotEntry(): Promise<Snapshot<T>> {
    if (cached && deps.now() - cached.completedAtMs < ttlMs) {
      return cached
    }
    if (inFlight) {
      return inFlight
    }
    if (freshQueued) {
      return freshQueued.promise
    }
    return runSnapshot()
  }

  async function getSnapshot(): Promise<T> {
    return (await getSnapshotEntry()).value
  }

  async function getSnapshotWithAge(
    afterMs?: number,
    signal?: AbortSignal
  ): Promise<{ value: T; capturedAgeMs: number }> {
    throwIfSignalAborted(signal)
    const { value, capturedAtMs } = await (afterMs === undefined
      ? waitForPromiseWithSignal(getSnapshotEntry(), signal)
      : captureAfter(afterMs, signal))
    if (afterMs !== undefined && capturedAtMs < afterMs) {
      throw new ProcessTableCaptureError('capture_before_request')
    }
    // Round toward older evidence for sub-millisecond capture inputs.
    return { value, capturedAgeMs: Math.max(0, Math.ceil(deps.now() - capturedAtMs)) }
  }

  async function captureAfter(afterMs: number, signal?: AbortSignal): Promise<Snapshot<T>> {
    signal?.throwIfAborted()
    if (cached && cached.capturedAtMs >= afterMs) {
      lastUsedMs = deps.now()
      return cached
    }
    // Only a capture deliberately started after the boundary can authorize cleanup. A poll may
    // discover that its argv was older after we joined it, particularly on macOS.
    if (inFlight && inFlightMode === 'after-boundary' && inFlightCapturedAtMs >= afterMs) {
      return waitForPromiseWithSignal(inFlight, signal)
    }
    // A stale capture can't authorize cleanup. Do not queue a new capture behind it after callers leave.
    const prior = inFlight ?? freshQueued?.promise
    if (prior) {
      await waitForPromiseWithSignal(prior, signal).catch(() => undefined)
      return captureAfter(afterMs, signal)
    }
    return waitForPromiseWithSignal(runSnapshot('after-boundary'), signal)
  }

  function getFreshSnapshot(): Promise<T> {
    const requestSequence = ++sequence
    if (freshQueued?.startSequence === null) {
      return freshQueued.promise.then(snapshotValue)
    }
    const priorFresh = freshQueued?.promise ?? null
    const priorScan = inFlight
    const entry: { promise: Promise<Snapshot<T>>; startSequence: number | null } = {
      promise: Promise.resolve(undefined as never),
      startSequence: null
    }
    entry.promise = Promise.resolve().then(async () => {
      for (const prior of [priorFresh, priorScan]) {
        if (!prior) {
          continue
        }
        try {
          await prior
        } catch {
          // The post-boundary scan below owns the confirmation result.
        }
      }
      entry.startSequence = ++sequence
      if (entry.startSequence <= requestSequence) {
        throw new Error('fresh process snapshot did not start after request')
      }
      return runSnapshot('fresh')
    })
    freshQueued = entry
    const clearQueued = (): void => {
      if (freshQueued === entry) {
        freshQueued = null
      }
    }
    void entry.promise.then(clearQueued, clearQueued)
    return entry.promise.then(snapshotValue)
  }

  function peekSnapshot(): Promise<T> | null {
    if (cached && deps.now() - cached.completedAtMs < ttlMs) {
      return Promise.resolve(cached.value)
    }
    return (inFlight ?? freshQueued?.promise)?.then(snapshotValue) ?? null
  }

  function peekSnapshotAfter(afterMs: number): Promise<T> | null {
    if (cached && deps.now() - cached.completedAtMs < ttlMs && cached.capturedAtMs >= afterMs) {
      return Promise.resolve(cached.value)
    }
    return inFlight && inFlightCapturedAtMs >= afterMs ? inFlight.then(snapshotValue) : null
  }

  return {
    getSnapshot,
    getSnapshotWithAge,
    getFreshSnapshot,
    peekSnapshot,
    peekSnapshotAfter,
    reset: () => {
      clearTimeout(expiryTimer ?? undefined)
      expiryTimer = null
      cached = null
      inFlight = null
      sequence = 0
      freshQueued = null
    }
  }
}

export function readProcessSnapshot<T>(
  reader: ReturnType<typeof createProcessTableSnapshotReader<T>>,
  fresh: boolean,
  afterMs?: number,
  signal?: AbortSignal
): Promise<T> {
  if (afterMs === undefined) {
    return fresh ? reader.getFreshSnapshot() : reader.getSnapshot()
  }
  const budget = AbortSignal.timeout(1_200)
  return reader
    .getSnapshotWithAge(afterMs, signal ? AbortSignal.any([budget, signal]) : budget)
    .then(({ value }) => value)
}
