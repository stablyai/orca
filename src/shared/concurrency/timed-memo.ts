import { waitForPromiseWithSignal } from './abort-signal-reason'

/** Half the libuv pool, 2 s per probe, 60 s cooldown after a timeout (hung network drive). */
export const TIMED_MEMO_STAT_CONCURRENCY = 2
export const TIMED_MEMO_TIMEOUT_MS = 2_000
const TIMED_MEMO_RETRY_MS = 60_000

type Remembered<T> = { until: number; pending: boolean; value: Promise<T> }

export function createTimedMemo<T>(now: () => number = Date.now, reuseMs = (_ms: number) => 0) {
  const entries = new Map<string, Remembered<T>>()
  return (
    key: string,
    caller: AbortSignal | undefined,
    read: (signal: AbortSignal) => Promise<T>
  ) => {
    const at = now()
    let entry = entries.get(key)
    if (!entry || (!entry.pending && at >= entry.until)) {
      for (const [k, old] of entries) {
        if (!old.pending && at >= old.until) {
          entries.delete(k)
        }
      }
      const limit = AbortSignal.timeout(TIMED_MEMO_TIMEOUT_MS)
      const raw = read(limit)
      const value = waitForPromiseWithSignal(raw, limit)
      const created: Remembered<T> = { until: Number.POSITIVE_INFINITY, pending: true, value }
      const settle = (): void => {
        created.pending = false
      }
      raw.then(settle, settle)
      value.then(
        () => {
          const end = now()
          created.until = end + reuseMs(end - at)
        },
        () => {
          created.until = now() + TIMED_MEMO_RETRY_MS
        }
      )
      entries.set(key, (entry = created))
    }
    return waitForPromiseWithSignal(entry.value, caller)
  }
}
