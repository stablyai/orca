// A wait: an automation that runs at most once, on its first event or at its deadline, then is deleted.
import {
  isFinalAutomationRunStatus,
  type AutomationRun
} from './automations/history/automation-run'
import type { Automation } from './automations/automation-definition'
import { groupedBy } from './collections/grouped-by'

/** Absent `by`: it runs only if an event comes, and ends unrun WAIT_EXPIRY_MS after it was made. */
export type AutomationOnce = { by?: number }

const DAY_MS = 24 * 60 * 60 * 1000
export const WAIT_EXPIRY_MS = 7 * DAY_MS
/** The furthest a wait's deadline may be from when it was made. */
export const WAIT_MAX_DEADLINE_MS = 360 * DAY_MS

/** When the tick takes it: its deadline, or its expiry without one. */
export function onceDueAt(automation: Pick<Automation, 'once' | 'createdAt'>): number | null {
  if (!automation.once) {
    return null
  }
  return automation.once.by ?? automation.createdAt + WAIT_EXPIRY_MS
}

/** When the host runs a wait: a bot's at its deadline or expiry; any other's only at its deadline,
 *  since it ends unrun at expiry. */
export function waitRunsAt(
  automation: Partial<Pick<Automation, 'once' | 'createdAt'>> & { bot?: unknown }
): number | undefined {
  const { once, createdAt } = automation
  return once && automation.bot && createdAt !== undefined
    ? (onceDueAt({ once, createdAt }) ?? undefined)
    : once?.by
}

/** Bounded exponential backoff for retrying one-time waits whose agent transiently failed to start. */
export const ONCE_START_RETRY_DELAYS_MS: readonly number[] = [
  2 * 60_000,
  5 * 60_000,
  15 * 60_000,
  30 * 60_000
]

/** Maximum total start attempts (initial attempt + retries) for a one-time wait before stopping. */
export const ONCE_MAX_START_ATTEMPTS = ONCE_START_RETRY_DELAYS_MS.length + 1

function isRetryableStartFailure(
  run: Pick<AutomationRun, 'status' | 'retryableStartFailure'>
): boolean {
  return run.status === 'dispatch_failed' && run.retryableStartFailure === true
}

/** Whether an existing run on a run-once wait never claimed its run and must not dedupe a retry. */
export function onceRunAllowsRetryRow(
  run: Pick<AutomationRun, 'status' | 'retryableStartFailure'>
): boolean {
  return run.status === 'skipped_unavailable' || isRetryableStartFailure(run)
}

/** A refused, missed, or transiently failed-before-start occurrence never starts the agent, so it doesn't spend the one run. */
function claimsTheRun(run: Pick<AutomationRun, 'status' | 'retryableStartFailure'>): boolean {
  return !run.status.startsWith('skipped_') && !isRetryableStartFailure(run)
}

/** Whether a one-time wait already recorded at least one retryable pre-start failure. */
export function onceHasRetryableStartFailure(
  runs: readonly Pick<AutomationRun, 'status' | 'trigger' | 'retryableStartFailure'>[]
): boolean {
  return runs.some((run) => run.trigger !== 'manual' && isRetryableStartFailure(run))
}

type OnceStartAttempt = Pick<AutomationRun, 'trigger'> &
  Partial<Pick<AutomationRun, 'scheduledFor'>>

/** Failed starts of one occurrence. Another only follows a failed one whose event the bot stopped taking,
 *  so each has its own tries. */
function startTries(failed: readonly OnceStartAttempt[], of: OnceStartAttempt): number {
  return failed.filter((run) => run.trigger === of.trigger && run.scheduledFor === of.scheduledFor)
    .length
}

function startsExhausted(failed: readonly OnceStartAttempt[]): boolean {
  return failed.some((run) => startTries(failed, run) >= ONCE_MAX_START_ATTEMPTS)
}

type OnceRunStart = Pick<AutomationRun, 'status' | 'trigger' | 'retryableStartFailure'> &
  OnceStartAttempt

/** Its one run has started (or exhausted all bounded start retries); nothing else may start another. */
export function onceClaimed(runs: readonly OnceRunStart[]): boolean {
  const failed: OnceRunStart[] = []
  for (const run of runs) {
    if (run.trigger === 'manual') {
      continue
    }
    if (claimsTheRun(run)) {
      return true
    }
    if (isRetryableStartFailure(run)) {
      failed.push(run)
    }
  }
  return startsExhausted(failed)
}

export type OnceStartRetryState =
  | { kind: 'none' }
  | { kind: 'claimed' }
  | { kind: 'exhausted' }
  | { kind: 'waiting'; nextAt: number }
  | {
      kind: 'retry'
      trigger: 'scheduled' | 'event'
      scheduledFor: number
      event?: AutomationRun['event']
    }

/** Pure backoff decision for a one-time wait from persisted runs (zero timers or extra state). */
export function onceStartRetryState(
  runs: readonly Pick<
    AutomationRun,
    | 'status'
    | 'trigger'
    | 'retryableStartFailure'
    | 'createdAt'
    | 'startedAt'
    | 'dispatchedAt'
    | 'launchedAt'
    | 'scheduledFor'
    | 'event'
  >[],
  now: number
): OnceStartRetryState {
  const failed: (typeof runs)[number][] = []
  for (const run of runs) {
    if (run.trigger === 'manual') {
      continue
    }
    if (claimsTheRun(run)) {
      return { kind: 'claimed' }
    }
    if (isRetryableStartFailure(run)) {
      failed.push(run)
    }
  }
  if (failed.length === 0) {
    return { kind: 'none' }
  }
  if (startsExhausted(failed)) {
    return { kind: 'exhausted' }
  }
  const failAt = (r: (typeof runs)[number]) =>
    Math.max(r.createdAt, r.startedAt ?? 0, r.dispatchedAt ?? 0, r.launchedAt ?? 0)
  let latest = failed[0]!
  let latestAt = failAt(latest)
  for (let i = 1; i < failed.length; i++) {
    const candidate = failed[i]!
    const candidateAt = failAt(candidate)
    if (candidateAt >= latestAt) {
      latest = candidate
      latestAt = candidateAt
    }
  }
  const nextAt = latestAt + ONCE_START_RETRY_DELAYS_MS[startTries(failed, latest) - 1]!
  if (now < nextAt) {
    return { kind: 'waiting', nextAt }
  }
  return {
    kind: 'retry',
    trigger: latest.trigger === 'event' ? 'event' : 'scheduled',
    scheduledFor: latest.scheduledFor,
    ...(latest.event ? { event: latest.event } : {})
  }
}

/** Its one run started and has since finished, or exhausted all bounded start retries. */
export function onceRunFinished(runs: readonly OnceRunStart[]): boolean {
  const failed: OnceRunStart[] = []
  const claimed: Pick<AutomationRun, 'status'>[] = []
  for (const run of runs) {
    if (run.trigger === 'manual') {
      continue
    }
    if (claimsTheRun(run)) {
      claimed.push(run)
    } else if (isRetryableStartFailure(run)) {
      failed.push(run)
    }
  }
  if (claimed.length > 0) {
    return claimed.every((run) => isFinalAutomationRunStatus(run.status))
  }
  return startsExhausted(failed)
}

/** How a wait's run ends it: on its event, or at its deadline. Run now ends nothing. Its Wait over
 *  card and the run's message both say this, so a chat can tell one from the other's twin. */
export function onceRunEnding(
  automation: Pick<Automation, 'once'>,
  run: Pick<AutomationRun, 'trigger' | 'scheduledFor' | 'event'>
): WaitEnding | undefined {
  if (!automation.once) {
    return undefined
  }
  if (run.trigger === 'scheduled') {
    return { kind: 'deadline', at: run.scheduledFor }
  }
  return run.trigger === 'event' && run.event
    ? {
        kind: 'event',
        at: run.event.occurredAt,
        ...(run.event.actor ? { actor: run.event.actor } : {})
      }
    : undefined
}

/** Its waits still waiting (their one run not started), deadlines first, soonest first. */
export function pendingWaits<T extends Pick<Automation, 'id' | 'once'>>(
  automations: readonly T[],
  runs:
    | readonly Pick<AutomationRun, 'automationId' | 'status' | 'trigger'>[]
    | ReadonlyMap<string, readonly Pick<AutomationRun, 'status' | 'trigger'>[]>
): T[] {
  const waiting = automations.filter((automation) => automation.once)
  if (waiting.length === 0) {
    return waiting
  }
  const runsByAutomation = 'get' in runs ? runs : groupedBy(runs, (run) => run.automationId)
  return waiting
    .filter((automation) => !onceClaimed(runsByAutomation.get(automation.id) ?? []))
    .sort((a, b) => waitDueAt(a) - waitDueAt(b))
}

/** A wait's deadline; one without sorts last. */
export function waitDueAt(automation: Pick<Automation, 'once'>): number {
  return automation.once?.by ?? Number.MAX_SAFE_INTEGER
}

/** How a wait ended, as its chat card says. */
export type WaitEnding =
  | { kind: 'event'; at: number; actor?: string }
  | { kind: 'deadline'; at: number }
  | { kind: 'expired'; at: number }

/** Its deadline came after it was made, within a year; the CLI also refuses one already past. */
export function assertAutomationOnce(automation: Pick<Automation, 'once' | 'createdAt'>): void {
  const by = automation.once?.by
  if (by === undefined) {
    return
  }
  if (!Number.isFinite(by) || by <= automation.createdAt) {
    throw new Error('A run-once automation needs a --by time after it was made.')
  }
  if (by > automation.createdAt + WAIT_MAX_DEADLINE_MS) {
    throw new Error('--by must be within a year.')
  }
}
