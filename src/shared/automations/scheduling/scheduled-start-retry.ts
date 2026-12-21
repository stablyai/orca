// A recurring automation whose latest slot failed to start transiently tries that slot again,
// with the same bounded backoff a one-time wait uses, until its next slot comes.
import type { AutomationRun } from '../history/automation-run'
import {
  isRetryableStartFailure,
  ONCE_MAX_START_ATTEMPTS,
  ONCE_START_RETRY_DELAYS_MS
} from '../../automation-once'

type RetryRun = Pick<
  AutomationRun,
  | 'status'
  | 'trigger'
  | 'retryableStartFailure'
  | 'scheduledFor'
  | 'createdAt'
  | 'startedAt'
  | 'dispatchedAt'
  | 'launchedAt'
>

/** The slot to try again now, from persisted runs; null when none is due. */
export function scheduledStartRetryDue(
  runs: readonly RetryRun[],
  nextRunAt: number,
  now: number
): number | null {
  // The next slot is due: it starts as usual rather than racing a retry of the old one.
  if (nextRunAt <= now) {
    return null
  }
  let slot: number | null = null
  for (const run of runs) {
    if (run.trigger === 'scheduled' && (slot === null || run.scheduledFor > slot)) {
      slot = run.scheduledFor
    }
  }
  if (slot === null) {
    return null
  }
  const tries = runs.filter((run) => run.trigger === 'scheduled' && run.scheduledFor === slot)
  if (!tries.every(isRetryableStartFailure) || tries.length >= ONCE_MAX_START_ATTEMPTS) {
    return null
  }
  const failedAt = Math.max(
    ...tries.map((run) =>
      Math.max(run.createdAt, run.startedAt ?? 0, run.dispatchedAt ?? 0, run.launchedAt ?? 0)
    )
  )
  return now >= failedAt + ONCE_START_RETRY_DELAYS_MS[tries.length - 1]! ? slot : null
}
