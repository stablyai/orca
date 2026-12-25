// Retries for automation runs whose agent failed to start, decided from saved runs alone.
import type { AutomationRun } from '../history/automation-run'

const START_RETRY_DELAYS_MS: readonly number[] = [2 * 60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000]

/** The first attempt plus its retries. */
export const MAX_START_ATTEMPTS = START_RETRY_DELAYS_MS.length + 1

export function isRetryableStartFailure(
  run: Pick<AutomationRun, 'status' | 'retryableStartFailure'>
): boolean {
  return run.status === 'dispatch_failed' && run.retryableStartFailure === true
}

/** A refused, missed, or transiently failed-before-start run never started the agent, so its occurrence is still unrun. */
export function claimsTheRun(
  run: Pick<AutomationRun, 'status' | 'retryableStartFailure'>
): boolean {
  return !run.status.startsWith('skipped_') && !isRetryableStartFailure(run)
}

/** A temporary failure, or a refusal before any agent opened: neither ends a failed occurrence's retries. */
export function allowsStartRetry(
  run: Pick<AutomationRun, 'status' | 'retryableStartFailure' | 'launchedAt'>
): boolean {
  return (
    isRetryableStartFailure(run) ||
    (run.status === 'skipped_unavailable' && run.launchedAt === undefined)
  )
}

type StartAttempt = Pick<AutomationRun, 'createdAt' | 'startedAt' | 'dispatchedAt' | 'launchedAt'>

export type StartRetryBackoff<Run> =
  | { kind: 'none' }
  | { kind: 'exhausted' }
  | { kind: 'waiting'; nextAt: number }
  | { kind: 'retry'; latest: Run }

function attemptedAt(run: StartAttempt): number {
  return Math.max(run.createdAt, run.startedAt ?? 0, run.dispatchedAt ?? 0, run.launchedAt ?? 0)
}

export function latestStartAttempt<Run extends StartAttempt>(
  runs: readonly Run[]
): Run | undefined {
  return runs.reduce<Run | undefined>(
    (newest, run) => (newest && attemptedAt(run) < attemptedAt(newest) ? newest : run),
    undefined
  )
}

/** Whether another attempt is due after these unstarted ones. */
export function startRetryBackoff<Run extends StartAttempt>(
  failed: readonly Run[],
  now: number
): StartRetryBackoff<Run> {
  const latest = latestStartAttempt(failed)
  if (!latest) {
    return { kind: 'none' }
  }
  if (failed.length >= MAX_START_ATTEMPTS) {
    return { kind: 'exhausted' }
  }
  const nextAt = attemptedAt(latest) + START_RETRY_DELAYS_MS[failed.length - 1]!
  return now < nextAt ? { kind: 'waiting', nextAt } : { kind: 'retry', latest }
}

/** The newest scheduled occurrence, when an attempt at it failed to start, none started, and another is due. */
export function scheduledStartRetryDue(
  runs: readonly (StartAttempt &
    Pick<
      AutomationRun,
      'status' | 'trigger' | 'retryableStartFailure' | 'scheduledFor' | 'rerun'
    >)[],
  now: number
): number | null {
  const scheduled = runs.filter((run) => run.trigger === 'scheduled')
  const scheduledFor = scheduled.reduce((max, run) => Math.max(max, run.scheduledFor), -Infinity)
  const attempts = scheduled.filter((run) => run.scheduledFor === scheduledFor)
  if (!attempts.some(isRetryableStartFailure) || !attempts.every(allowsStartRetry)) {
    return null
  }
  const firstAttemptAt = Math.min(...attempts.map((run) => run.createdAt))
  // Run now, or a Rerun of this occurrence, already did its job.
  const ranByHand = runs.some(
    (run) =>
      run.trigger === 'manual' &&
      run.createdAt >= firstAttemptAt &&
      (!run.rerun || run.scheduledFor === scheduledFor) &&
      claimsTheRun(run)
  )
  return !ranByHand && startRetryBackoff(attempts, now).kind === 'retry' ? scheduledFor : null
}
