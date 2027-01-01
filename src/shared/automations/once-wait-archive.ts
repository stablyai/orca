// Pure classification for one-time bot waits: only ended one-time waits archive; pending waits,
// running jobs, and recurring schedules are strictly preserved.
import { onceDueAt, onceRunFinished, onceStartRetryState, waitRuns } from '../automation-once'
import { groupedBy } from '../collections/grouped-by'
import type { Automation, OnceWaitArchiveReason } from './automation-definition'
import {
  AUTOMATION_RUN_CANCELLED_ERROR,
  isFinalAutomationRunStatus,
  type AutomationRun
} from './history/automation-run'

export type { OnceWaitArchiveReason } from './automation-definition'

/** Maximum automation ids accepted in a single `automation.archiveEndedWaits` RPC request. */
export const MAX_ARCHIVE_ENDED_WAITS_BATCH_SIZE = 1_000

export type OnceWaitLifecycleState =
  | 'not-once'
  | 'archived'
  | 'running'
  | 'pending'
  | OnceWaitArchiveReason

export type ClassifyOnceWaitOptions = {
  /** Keep an enabled wait with a deadline wake-up to run (any bot wait, or a non-bot wait with
   *  an explicit `once.by`) pending until the host launches or settles it. */
  preservePausedBotExpiry?: boolean
}

type ClassifiedWaitAutomation = Pick<
  Automation,
  'id' | 'once' | 'createdAt' | 'enabled' | 'archivedAt' | 'bot'
>

type ClassifiedWaitRun = Pick<
  AutomationRun,
  | 'automationId'
  | 'status'
  | 'trigger'
  | 'retryableStartFailure'
  | 'createdAt'
  | 'startedAt'
  | 'dispatchedAt'
  | 'launchedAt'
  | 'scheduledFor'
  | 'event'
  | 'error'
  | 'errorCode'
>

export function hasActiveAutomationRun(runs: readonly Pick<AutomationRun, 'status'>[]): boolean {
  return runs.some((run) => !isFinalAutomationRunStatus(run.status))
}

function hasCancelledRun(
  automation: Pick<Automation, 'once'>,
  runs: readonly Pick<
    AutomationRun,
    'trigger' | 'createdAt' | 'scheduledFor' | 'error' | 'errorCode'
  >[]
): boolean {
  return waitRuns(automation, runs).some(
    (run) =>
      run.trigger !== 'manual' &&
      (run.errorCode === 'runCancelled' || run.error === AUTOMATION_RUN_CANCELLED_ERROR)
  )
}

/** Archive reason for a one-time wait whose run finished: `'cancelled'` if cancelled, else `'finished'`. */
export function onceWaitArchiveReasonForFinishedRuns(
  automation: Pick<Automation, 'once'>,
  runs: readonly Pick<
    AutomationRun,
    'trigger' | 'createdAt' | 'scheduledFor' | 'error' | 'errorCode'
  >[]
): Extract<OnceWaitArchiveReason, 'finished' | 'cancelled'> {
  return hasCancelledRun(automation, runs) ? 'cancelled' : 'finished'
}

function hasTerminalNonPausedSkip(
  automation: Pick<Automation, 'once'>,
  runs: readonly Pick<AutomationRun, 'trigger' | 'createdAt' | 'scheduledFor' | 'status'>[]
): boolean {
  return waitRuns(automation, runs).some(
    (run) =>
      run.trigger !== 'manual' &&
      (run.status === 'skipped_missed' ||
        run.status === 'skipped_precheck' ||
        run.status === 'skipped_needs_interactive_auth')
  )
}

export function isEndedOnceWaitState(
  state: OnceWaitLifecycleState
): state is OnceWaitArchiveReason {
  return state === 'finished' || state === 'expired' || state === 'cancelled'
}

/** Classifies a stored automation for one-time wait auto-archiving and bulk cleanup. */
export function classifyOnceWait(
  automation: ClassifiedWaitAutomation,
  runs: readonly Omit<ClassifiedWaitRun, 'automationId'>[],
  now: number,
  options?: ClassifyOnceWaitOptions
): OnceWaitLifecycleState {
  if (!automation.once) {
    return 'not-once'
  }
  if (automation.archivedAt !== undefined) {
    return 'archived'
  }
  if (hasActiveAutomationRun(runs)) {
    return 'running'
  }
  const retry = onceStartRetryState(automation, runs, now)
  if (retry.kind === 'waiting' || retry.kind === 'retry') {
    return 'pending'
  }
  if (onceRunFinished(automation, runs)) {
    return hasCancelledRun(automation, runs) ? 'cancelled' : 'finished'
  }
  if (!automation.enabled || hasCancelledRun(automation, runs)) {
    return 'cancelled'
  }
  const dueAt = onceDueAt(automation)
  if (dueAt !== null && dueAt <= now) {
    if (
      options?.preservePausedBotExpiry &&
      (automation.bot || automation.once.by !== undefined) &&
      !hasTerminalNonPausedSkip(automation, runs)
    ) {
      return 'pending'
    }
    return 'expired'
  }
  return 'pending'
}

export function isEligibleForOnceWaitAutoArchive(
  automation: ClassifiedWaitAutomation,
  runs: readonly Omit<ClassifiedWaitRun, 'automationId'>[],
  now: number,
  options?: ClassifyOnceWaitOptions
): OnceWaitArchiveReason | null {
  const state = classifyOnceWait(automation, runs, now, options)
  return isEndedOnceWaitState(state) ? state : null
}

export type EndedOnceWaitCandidate = {
  id: string
  reason: OnceWaitArchiveReason
}

/** Selects only ended one-time waits; pending waits, running jobs, and recurring schedules stay untouched. */
export function collectEndedOnceWaits(
  automations: readonly ClassifiedWaitAutomation[],
  runs:
    | readonly ClassifiedWaitRun[]
    | ReadonlyMap<string, readonly Omit<ClassifiedWaitRun, 'automationId'>[]>,
  now: number,
  options?: ClassifyOnceWaitOptions
): EndedOnceWaitCandidate[] {
  const runsByAutomation = 'get' in runs ? runs : groupedBy(runs, (run) => run.automationId)
  const ended: EndedOnceWaitCandidate[] = []
  for (const automation of automations) {
    const reason = isEligibleForOnceWaitAutoArchive(
      automation,
      runsByAutomation.get(automation.id) ?? [],
      now,
      options
    )
    if (reason) {
      ended.push({ id: automation.id, reason })
    }
  }
  return ended
}
