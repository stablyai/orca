import {
  DEADLINE_PASSED,
  createSettleNotifier,
  monotonicNow,
  type Settled
} from '../../concurrency/deadline-settle-notifier'
import type { LibprocAddon, LibprocProcessRow, LibprocQuery } from './libproc-addon'

type NativeRead = {
  /** Creation order; once submitted, a read serves only callers registered before it was created. */
  sequence: number
  /** Submission waits a microtask so callers registered in the same turn share one worker. */
  readonly submitted: boolean
  wait: (deadline: number) => Promise<Settled<LibprocProcessRow[] | null> | typeof DEADLINE_PASSED>
}

// Identical fresh reads share one worker; each caller still races its own deadline, so a stalled pool times them all out.
const sharedReads = new Map<string, NativeRead>()
let nextSequence = 0
let outstandingReads = 0
// Bound the work left behind by callers that reach their deadlines.
const MAX_OUTSTANDING_READS = 8
const slotWaiters = new Set<() => void>()
// A timeout at capacity only warrants fallback until the next completion.
let poolStalled = false
let nextStallWarning = Number.NEGATIVE_INFINITY
const STALL_WARNING_INTERVAL_MS = 30_000
let retryAfterRejection = Number.NEGATIVE_INFINITY
// A rejecting addon (failed sysctl) backs off 1s, 2s, 4s… up to 30s instead of retrying every poll.
const REJECTION_BACKOFF_MS = 1_000
const MAX_REJECTION_BACKOFF_MS = 30_000
let consecutiveRejections = 0

function noteSettled(ok: boolean): void {
  if (ok) {
    consecutiveRejections = 0
    return
  }
  const backoff = Math.min(
    MAX_REJECTION_BACKOFF_MS,
    REJECTION_BACKOFF_MS * 2 ** Math.min(consecutiveRejections, 15)
  )
  consecutiveRejections += 1
  retryAfterRejection = Math.max(retryAfterRejection, monotonicNow() + backoff)
}

export function hasNativeReadSlot(): boolean {
  return outstandingReads < MAX_OUTSTANDING_READS
}

export function isNativeReaderHealthy(): boolean {
  return !poolStalled && monotonicNow() >= retryAfterRejection
}

/** Register a request: only reads submitted from now on may serve it, so an earlier poll's abandoned read
 * (whose exited pids may since be reused, and which teardown would signal) never does. Clock-free. */
export function registerNativeRequest(): number {
  return nextSequence
}

function submitRead(addon: LibprocAddon, query: LibprocQuery, key: string): NativeRead {
  const submission = { submitted: false }
  const pending = new Promise<LibprocProcessRow[] | null>((resolve, reject) => {
    queueMicrotask(() => {
      submission.submitted = true
      try {
        addon.readProcessTable(query).then(resolve, reject)
      } catch (error) {
        reject(error)
      }
    })
  })
  const read: NativeRead = {
    sequence: nextSequence++,
    get submitted() {
      return submission.submitted
    },
    wait: createSettleNotifier(pending)
  }
  outstandingReads += 1
  sharedReads.set(key, read)
  const release = (): void => {
    outstandingReads -= 1
    poolStalled = false
    if (sharedReads.get(key) === read) {
      sharedReads.delete(key)
    }
    for (const waiter of slotWaiters) {
      waiter()
    }
    slotWaiters.clear()
  }
  pending.then(
    () => {
      noteSettled(true)
      release()
    },
    () => {
      noteSettled(false)
      release()
    }
  )
  return read
}

function waitForSlot(deadline: number): Promise<boolean> {
  return new Promise((resolve) => {
    const waiter = (): void => {
      clearTimeout(timer)
      resolve(true)
    }
    slotWaiters.add(waiter)
    const timer = setTimeout(
      () => {
        slotWaiters.delete(waiter)
        resolve(false)
      },
      Math.max(0, deadline - monotonicNow())
    )
  })
}

/** Rows from a read submitted after `registeredSequence` (null: -t named no terminal); 'stalled' sends the caller to ps.
 * Rejects when the addon does, which also backs the reader off. */
export async function readFreshNativeTable(
  addon: LibprocAddon,
  query: LibprocQuery,
  registeredSequence: number,
  deadline: number
): Promise<LibprocProcessRow[] | null | typeof DEADLINE_PASSED | 'stalled'> {
  const key = JSON.stringify(query)
  for (;;) {
    const shared = sharedReads.get(key)
    let read: NativeRead
    if (shared && (!shared.submitted || shared.sequence >= registeredSequence)) {
      read = shared
    } else if (hasNativeReadSlot()) {
      read = submitRead(addon, query, key)
    } else if (poolStalled) {
      return 'stalled'
    } else {
      if (await waitForSlot(deadline)) {
        // A completion can wake an overdue caller before its timer. Spend no more time on either path.
        if (monotonicNow() >= deadline) {
          return DEADLINE_PASSED
        }
        continue
      }
      if (hasNativeReadSlot()) {
        return DEADLINE_PASSED
      }
      poolStalled = true
      const now = monotonicNow()
      if (now >= nextStallWarning) {
        nextStallWarning = now + STALL_WARNING_INTERVAL_MS
        console.warn('[process-table] native reads at capacity; using ps until a slot opens')
      }
      return 'stalled'
    }
    const settled = await read.wait(deadline)
    if (settled === DEADLINE_PASSED) {
      return DEADLINE_PASSED
    }
    if (!settled.ok) {
      throw settled.error
    }
    return settled.value
  }
}
