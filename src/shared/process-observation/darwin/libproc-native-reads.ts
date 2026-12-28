import {
  DEADLINE_PASSED,
  createSettleNotifier,
  monotonicNow,
  type Settled
} from '../../concurrency/deadline-settle-notifier'
import type { LibprocAddon, LibprocProcessRow, LibprocQuery } from './libproc-addon'
import { isProcessQueryStalledError } from './process-query-protocol'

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
// Workers queued behind a saturated libuv pool would otherwise pile up one per poll.
const MAX_OUTSTANDING_READS = 8
const slotWaiters = new Set<() => void>()
// A pool pinned at the cap past a caller's whole deadline is stalled: hand callers back to ps for a while.
const STALLED_POOL_COOL_DOWN_MS = 30_000
let unhealthyUntil = Number.NEGATIVE_INFINITY
// Set when the cap outlived a caller's deadline; cleared once any read settles.
let poolStalled = false
// A rejecting addon (failed sysctl) backs off 1s, 2s, 4s… up to the stalled cool-down instead of retrying every poll.
const REJECTION_BACKOFF_MS = 1_000
let consecutiveRejections = 0

function noteSettled(ok: boolean, helperStalled = false): void {
  if (ok) {
    consecutiveRejections = 0
    return
  }
  if (helperStalled) {
    return
  }
  const backoff = Math.min(
    STALLED_POOL_COOL_DOWN_MS,
    REJECTION_BACKOFF_MS * 2 ** Math.min(consecutiveRejections, 15)
  )
  consecutiveRejections += 1
  unhealthyUntil = Math.max(unhealthyUntil, monotonicNow() + backoff)
}

export function hasNativeReadSlot(): boolean {
  return outstandingReads < MAX_OUTSTANDING_READS
}

export function isNativeReaderHealthy(): boolean {
  return monotonicNow() >= unhealthyUntil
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
    (error) => {
      noteSettled(false, isProcessQueryStalledError(error))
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

/** Rows from a read submitted after `registeredSequence` (null: -t named no terminal); 'stalled' sends the caller to ps,
 * while 'helper-stalled' means the out-of-process helper timed out on a hung mount (do NOT fall back to ps). */
export async function readFreshNativeTable(
  addon: LibprocAddon,
  query: LibprocQuery,
  registeredSequence: number,
  deadline: number
): Promise<LibprocProcessRow[] | null | typeof DEADLINE_PASSED | 'stalled' | 'helper-stalled'> {
  const key = JSON.stringify(query)
  for (;;) {
    const shared = sharedReads.get(key)
    let read: NativeRead
    if (shared && (!shared.submitted || shared.sequence >= registeredSequence)) {
      read = shared
    } else if (hasNativeReadSlot()) {
      read = submitRead(addon, query, key)
    } else if (poolStalled) {
      if (addon.isOutOfProcessHelper) {
        return 'helper-stalled'
      }
      // Cool-down over but the stalled reads still hold the cap: no caller should wait its timeout to learn that.
      unhealthyUntil = monotonicNow() + STALLED_POOL_COOL_DOWN_MS
      return 'stalled'
    } else {
      // Queue behind the cap (a startup-restore burst) instead of bursting ps.
      if (!(await waitForSlot(deadline))) {
        if (outstandingReads >= MAX_OUTSTANDING_READS) {
          if (addon.isOutOfProcessHelper) {
            return 'helper-stalled'
          }
          poolStalled = true
          unhealthyUntil = monotonicNow() + STALLED_POOL_COOL_DOWN_MS
          console.warn('[process-table] libuv pool stalled; using ps for 30s')
          return 'stalled'
        }
        return DEADLINE_PASSED
      }
      continue
    }
    const settled = await read.wait(deadline)
    if (settled === DEADLINE_PASSED) {
      return DEADLINE_PASSED
    }
    if (!settled.ok) {
      if (isProcessQueryStalledError(settled.error)) {
        return 'helper-stalled'
      }
      throw settled.error
    }
    return settled.value
  }
}
