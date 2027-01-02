// A wait: an automation that runs at most once, on its first event or at its deadline, then is deleted.
import {
  isFinalAutomationRunStatus,
  type AutomationRun
} from './automations/history/automation-run'
import type { Automation } from './automations/automation-definition'
import {
  claimsTheRun,
  isRetryableStartFailure,
  MAX_START_ATTEMPTS,
  startRetryBackoff
} from './automations/scheduling/automation-start-retry'
import { groupedBy } from './collections/grouped-by'

/** Absent `by`: it runs only if an event comes, and ends unrun WAIT_EXPIRY_MS after it was made. */
export type AutomationOnce = {
  by?: number
  /** When an edit made an existing automation a wait; its host sets it, and older hosts omit it. */
  since?: number
}

const DAY_MS = 24 * 60 * 60 * 1000
export const WAIT_EXPIRY_MS = 7 * DAY_MS
/** The furthest a wait's deadline may be from when it was made. */
export const WAIT_MAX_DEADLINE_MS = 365 * DAY_MS

type Wait = Pick<Automation, 'once'>

/** When it became a wait; for any other automation, when it was made. */
export function waitMadeAt({ once, createdAt }: Pick<Automation, 'once' | 'createdAt'>): number {
  return once?.since ?? createdAt
}

type RunTimes = Pick<AutomationRun, 'trigger' | 'createdAt' | 'scheduledFor'>

/** The runs that can be a wait's one run: none from before an edit made it a wait. A scheduled one
 *  goes by its slot, since the old schedule's last slot can start just after the edit. */
export function waitRuns<Run extends RunTimes>(
  { once }: Wait,
  runs: readonly Run[]
): readonly Run[] {
  const since = once?.since
  return since === undefined
    ? runs
    : runs.filter((run) => (run.trigger === 'scheduled' ? run.scheduledFor : run.createdAt) > since)
}

/** The `once` an edit saves; only a change from repeating starts the wait anew. */
export function onceAfterEdit(
  { once: saved }: Wait,
  { by }: AutomationOnce,
  now: number
): AutomationOnce {
  const since = saved ? saved.since : now
  return { ...(by !== undefined ? { by } : {}), ...(since !== undefined ? { since } : {}) }
}

/** When the tick takes it: its deadline, or its expiry without one. */
export function onceDueAt(automation: Pick<Automation, 'once' | 'createdAt'>): number | null {
  if (!automation.once) {
    return null
  }
  return automation.once.by ?? waitMadeAt(automation) + WAIT_EXPIRY_MS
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

type WaitRun = RunTimes &
  Pick<AutomationRun, 'status' | 'retryableStartFailure'> &
  Partial<
    Pick<
      AutomationRun,
      'notStarted' | 'launchedAt' | 'chatSessionId' | 'terminalSessionId' | 'terminalPaneKey'
    >
  >

/** Whether a finalized run failed before its prompt was ever delivered to an agent or chat. */
function runFailedBeforeDelivery(run: WaitRun): boolean {
  if (run.status !== 'dispatch_failed') {
    return false
  }
  if (run.notStarted === true || run.retryableStartFailure === true) {
    return true
  }
  return (
    run.launchedAt === undefined &&
    !run.chatSessionId &&
    !run.terminalSessionId &&
    !run.terminalPaneKey
  )
}

/** Whether an existing run on a run-once wait never claimed its run and must not dedupe a retry. */
export function onceRunAllowsRetryRow(
  run: Pick<AutomationRun, 'status' | 'retryableStartFailure'>
): boolean {
  return run.status === 'skipped_unavailable' || isRetryableStartFailure(run)
}

/** Whether a one-time wait already recorded at least one retryable pre-start failure. */
export function onceHasRetryableStartFailure(wait: Wait, runs: readonly WaitRun[]): boolean {
  return waitRuns(wait, runs).some(
    (run) => run.trigger !== 'manual' && isRetryableStartFailure(run)
  )
}

/** Its one run has started (or exhausted all bounded start retries); nothing else may start another. */
export function onceClaimed(wait: Wait, runs: readonly WaitRun[]): boolean {
  let retryableFailures = 0
  for (const run of waitRuns(wait, runs)) {
    if (run.trigger === 'manual') {
      continue
    }
    if (claimsTheRun(run)) {
      return true
    }
    if (isRetryableStartFailure(run)) {
      retryableFailures += 1
    }
  }
  return retryableFailures >= MAX_START_ATTEMPTS
}

type OnceStartRetryState =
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
  wait: Wait,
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
  for (const run of waitRuns(wait, runs)) {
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
  const backoff = startRetryBackoff(failed, now)
  if (backoff.kind !== 'retry') {
    return backoff
  }
  const { latest } = backoff
  return {
    kind: 'retry',
    trigger: latest.trigger === 'event' ? 'event' : 'scheduled',
    scheduledFor: latest.scheduledFor,
    ...(latest.event ? { event: latest.event } : {})
  }
}

type OnceDeliverySummary = {
  deliveredNonManual: Pick<AutomationRun, 'status'>[]
  retryableFailures: number
  nonRetryableUndelivered: boolean
  latestUndeliveredAt: number
}

function summarizeOnceDelivery(scoped: readonly WaitRun[]): OnceDeliverySummary {
  const deliveredNonManual: Pick<AutomationRun, 'status'>[] = []
  let retryableFailures = 0
  let nonRetryableUndelivered = false
  let latestUndeliveredAt = -Infinity
  for (const run of scoped) {
    if (run.trigger === 'manual') {
      continue
    }
    if (claimsTheRun(run)) {
      if (runFailedBeforeDelivery(run)) {
        nonRetryableUndelivered = true
        latestUndeliveredAt = Math.max(latestUndeliveredAt, run.createdAt)
      } else {
        deliveredNonManual.push(run)
      }
    } else if (isRetryableStartFailure(run)) {
      retryableFailures += 1
      latestUndeliveredAt = Math.max(latestUndeliveredAt, run.createdAt)
    }
  }
  return { deliveredNonManual, retryableFailures, nonRetryableUndelivered, latestUndeliveredAt }
}

function manualDeliveredAfterFailure(
  scoped: readonly WaitRun[],
  latestUndeliveredAt: number
): WaitRun[] {
  return scoped.filter(
    (run) =>
      run.trigger === 'manual' &&
      run.createdAt >= latestUndeliveredAt &&
      claimsTheRun(run) &&
      !runFailedBeforeDelivery(run)
  )
}

/**
 * Its one run exhausted all bounded start retries or failed before delivery, and no later manual
 * run has delivered it: keep it in the list as failed with its history so the owner can run it again.
 */
export function onceDeliveryFailed(wait: Wait, runs: readonly WaitRun[]): boolean {
  const scoped = waitRuns(wait, runs)
  const { deliveredNonManual, retryableFailures, nonRetryableUndelivered, latestUndeliveredAt } =
    summarizeOnceDelivery(scoped)
  if (deliveredNonManual.length > 0) {
    return false
  }
  if (!nonRetryableUndelivered && retryableFailures < MAX_START_ATTEMPTS) {
    return false
  }
  return manualDeliveredAfterFailure(scoped, latestUndeliveredAt).length === 0
}

/** A previously delivery-failed wait currently has a manual rerun in progress. */
export function onceHasActiveManualRerun(wait: Wait, runs: readonly WaitRun[]): boolean {
  const scoped = waitRuns(wait, runs)
  const { deliveredNonManual, retryableFailures, nonRetryableUndelivered, latestUndeliveredAt } =
    summarizeOnceDelivery(scoped)
  if (
    deliveredNonManual.length > 0 ||
    (!nonRetryableUndelivered && retryableFailures < MAX_START_ATTEMPTS)
  ) {
    return false
  }
  return manualDeliveredAfterFailure(scoped, latestUndeliveredAt).some(
    (run) => !isFinalAutomationRunStatus(run.status)
  )
}

/**
 * Its one run was delivered (automatically, or by a manual rerun after a failed delivery) and has
 * since finished: safe to remove. Delivery failures with no succeeding rerun stay so the owner can
 * inspect history and run it again.
 */
export function onceRunFinished(wait: Wait, runs: readonly WaitRun[]): boolean {
  const scoped = waitRuns(wait, runs)
  const { deliveredNonManual, retryableFailures, nonRetryableUndelivered, latestUndeliveredAt } =
    summarizeOnceDelivery(scoped)
  if (deliveredNonManual.length > 0) {
    return deliveredNonManual.every((run) => isFinalAutomationRunStatus(run.status))
  }
  if (nonRetryableUndelivered || retryableFailures >= MAX_START_ATTEMPTS) {
    const manualDelivered = manualDeliveredAfterFailure(scoped, latestUndeliveredAt)
    return (
      manualDelivered.length > 0 &&
      manualDelivered.every((run) => isFinalAutomationRunStatus(run.status))
    )
  }
  return false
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
    | readonly (RunTimes & Pick<AutomationRun, 'automationId' | 'status'>)[]
    | ReadonlyMap<string, readonly (RunTimes & Pick<AutomationRun, 'status'>)[]>
): T[] {
  const waiting = automations.filter((automation) => automation.once)
  if (waiting.length === 0) {
    return waiting
  }
  const runsByAutomation = 'get' in runs ? runs : groupedBy(runs, (run) => run.automationId)
  return waiting
    .filter((automation) => !onceClaimed(automation, runsByAutomation.get(automation.id) ?? []))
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
  const madeAt = waitMadeAt(automation)
  if (!Number.isFinite(by) || by <= madeAt) {
    throw new Error('A run-once automation needs a --by time after it was made.')
  }
  if (by > madeAt + WAIT_MAX_DEADLINE_MS) {
    throw new Error('--by must be within a year.')
  }
}
