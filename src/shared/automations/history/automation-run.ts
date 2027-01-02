import type { SetupTrustMismatch } from '../../worktree/create-types'
import type { TaskSourceContext, WorkspaceRunContext } from '../../work-items/task-source-context'
import type { AutomationBotResultsTo } from '../../automation-bot-target'
import type { AutomationRunEvent } from '../../automation-event-triggers'
import type { AutomationTriggeredBy } from '../../bots/access/bot-acts-for'
import { AUTOMATION_RUN_FAILURE_COPY } from './automation-run-failure-copy'
import type { AutomationRunSessionState } from './automation-run-session'

export type AutomationRunStatus =
  | 'pending'
  | 'dispatching'
  | 'dispatched'
  | 'completed'
  | 'skipped_precheck'
  | 'skipped_missed'
  | 'skipped_unavailable'
  | 'skipped_needs_interactive_auth'
  | 'dispatch_failed'

export type AutomationRunTrigger = 'scheduled' | 'manual' | 'event'

export type AutomationRunWaitingOn = 'permission' | 'question' | 'quiet'

/** Derived at read time for a non-final run; never persisted. */
export type AutomationRunWaiting = {
  on: AutomationRunWaitingOn
  since: number
  what?: string
}

/** The error a cancelled run records; a later completion of its agent does not replace it. */
export const AUTOMATION_RUN_CANCELLED_ERROR = AUTOMATION_RUN_FAILURE_COPY.runCancelled

/** Statuses a run can never leave; only these are safe to evict from history. */
/** The occurrence a run stands for: its scheduled slot, or a folded run's latest occurrence. */
export function getAutomationRunOccurrenceAt(
  run: Pick<AutomationRun, 'scheduledFor' | 'occurrenceCount' | 'lastOccurrenceAt'>
): number {
  return (run.occurrenceCount ?? 1) > 1 &&
    run.lastOccurrenceAt !== undefined &&
    run.lastOccurrenceAt > run.scheduledFor
    ? run.lastOccurrenceAt
    : run.scheduledFor
}

/**
 * The time a run is listed under everywhere (list, detail, rail, run tables): its occurrence.
 * A Rerun keeps the occurrence it retries, so it is listed under when it was started.
 */
export function getAutomationRunListedAt(
  run: Pick<
    AutomationRun,
    'scheduledFor' | 'occurrenceCount' | 'lastOccurrenceAt' | 'rerun' | 'createdAt'
  >
): number {
  return run.rerun ? run.createdAt : getAutomationRunOccurrenceAt(run)
}

export function isFinalAutomationRunStatus(status: AutomationRunStatus): boolean {
  return (
    status === 'completed' ||
    status === 'dispatch_failed' ||
    status === 'skipped_precheck' ||
    status === 'skipped_missed' ||
    status === 'skipped_unavailable' ||
    status === 'skipped_needs_interactive_auth'
  )
}

/** The run's agent ended its turn, cleanly or on an error, and rests at its composer. */
export function automationRunTurnEnded(run: Pick<AutomationRun, 'status' | 'errorCode'>): boolean {
  return run.status === 'completed' || run.errorCode === 'agentStoppedOnError'
}

/** Folded runs keep their first occurrence's timestamps, so the latest occurrence is when it last ran. */
export function getAutomationRunLastRunAt(
  run: Pick<
    AutomationRun,
    'dispatchedAt' | 'startedAt' | 'createdAt' | 'occurrenceCount' | 'lastOccurrenceAt'
  >
): number {
  const at = run.dispatchedAt ?? run.startedAt ?? run.createdAt
  return (run.occurrenceCount ?? 1) > 1 && run.lastOccurrenceAt && run.lastOccurrenceAt > at
    ? run.lastOccurrenceAt
    : at
}

export type AutomationRunUsageProvider = 'claude' | 'codex'

export type AutomationRunUsageStatus = 'known' | 'unavailable'

export type AutomationRunUsageAttribution = 'provider_session_time_window'

export type AutomationRunUsageUnavailableReason =
  | 'run_not_finished'
  | 'provider_unsupported'
  | 'remote_usage_unavailable'
  | 'usage_not_enabled'
  | 'scan_failed'
  | 'no_matching_session'
  | 'ambiguous_session'

export type AutomationRunUsage = {
  status: AutomationRunUsageStatus
  provider: AutomationRunUsageProvider | null
  model: string | null
  inputTokens: number | null
  outputTokens: number | null
  cacheReadTokens: number | null
  cacheWriteTokens: number | null
  reasoningOutputTokens: number | null
  totalTokens: number | null
  estimatedCostUsd: number | null
  estimatedCostSource: 'api_equivalent' | null
  /** Some of the run's tokens have no price, so `estimatedCostUsd` leaves them out. Older hosts and records omit it. */
  hasUnpricedModels?: true
  providerSessionId: string | null
  attribution: AutomationRunUsageAttribution | null
  collectedAt: number
  unavailableReason: AutomationRunUsageUnavailableReason | null
  unavailableMessage: string | null
}

export type AutomationRunOutputSnapshot = {
  format: 'plain_text'
  content: string
  capturedAt: number
  truncated: boolean
}

export type AutomationPrecheckResult = {
  command: string
  exitCode: number | null
  timedOut: boolean
  durationMs: number
  stdout: string
  stderr: string
  stdoutTruncated: boolean
  stderrTruncated: boolean
  error: string | null
  startedAt: number
  completedAt: number
}

export type AutomationRunStarter = {
  sessionId: string
}

export type AutomationRun = {
  id: string
  automationId: string
  runContext?: WorkspaceRunContext | null
  sourceContext?: TaskSourceContext | null
  title: string
  scheduledFor: number
  /** The automation's timezone when the run was made; older records omit it. */
  scheduledTimezone?: string
  /** Set on a Rerun: the run it was started from, and the first run of that chain. */
  rerun?: { sourceRunId: string; originalRunId: string }
  status: AutomationRunStatus
  trigger: AutomationRunTrigger
  workspaceId: string | null
  /** Keep run history understandable after workspace deletion removes live metadata. */
  workspaceDisplayName?: string | null
  /** 'chat' for a structured-session run (a bot or a chat-surface automation), whose id is chatSessionId. */
  sessionKind: 'terminal' | 'chat'
  chatSessionId: string | null
  terminalSessionId: string | null
  /** Retain the executed pane/PTY because terminal tabs may later point elsewhere. Hosts before v1.4.100 omit both. */
  terminalPaneKey?: string | null
  terminalPtyId?: string | null
  outputSnapshot: AutomationRunOutputSnapshot | null
  /** Hosts before v1.4.36 omit it. */
  precheckResult?: AutomationPrecheckResult | null
  usage: AutomationRunUsage | null
  error: string | null
  /** Localizes `error`; old records omit it and clients show `error` as stored. */
  errorCode?: string
  errorParams?: Record<string, string | number>
  /** Redacted one-line provider error behind a failure's Details; older hosts omit it. */
  providerDetail?: string
  startedAt: number | null
  dispatchedAt: number | null
  /**
   * The dispatch-start time (taken just before the dispatcher runs, the same instant as
   * `dispatchedAt`), recorded only once the launch produced a terminal or chat session, even
   * if the run failed afterwards (prompt delivery, a partial start). It is not a measured
   * open time. Survives terminal retention clearing the pane key. Absent on older records
   * and on runs that never launched.
   */
  launchedAt?: number
  createdAt: number
  /** Persist unique run numbers; retention makes retained count unsuitable. */
  runNumber?: number
  /** Fold consecutive identical target refusals instead of recording each occurrence; absence counts as one. */
  occurrenceCount?: number
  /** `scheduledFor` of the most recently folded occurrence; absent until one folds. */
  lastOccurrenceAt?: number
  /** The latest event folded into it; a manual run of an event automation replays the latest one. */
  event?: AutomationRunEvent
  /** Who did the event that started it, kept as it was when later events fold in; never whom it acts for. */
  triggeredBy?: AutomationTriggeredBy
  /** Where its result goes: the automation's choice as the run was made. Older hosts omit it. */
  resultsTo?: AutomationBotResultsTo
  /** The chat that manually started this run, notified once if it blocks or goes quiet. */
  startedBy?: AutomationRunStarter
  /** Keys of the earlier events folded into it, oldest first, so a resend of any is known. */
  eventKeys?: readonly string[]
  /** Its event was a message the bot answered: the bot's conversation turn ran it, in that chat. */
  handledInTurn?: true
  /** The run failed before any agent turn started (for example a pre-start refusal after admission). */
  notStarted?: true
  /** A transient pre-start failure that its scheduler may retry with bounded backoff. */
  retryableStartFailure?: true
  /** Setup was skipped: the new workspace's branch has different setup than the automation approved. */
  setupSkippedReason?: AutomationRunSetupSkippedReason
  /** The skipped setup content, so it can be reviewed and approved for later runs. Older hosts omit it. */
  setupSkippedContent?: SetupTrustMismatch
  /** Its session's idle/waiting timer, or why it was closed. Older hosts omit it. */
  session?: AutomationRunSessionState
  /** Derived on read for non-final runs (never stored); older hosts omit it. */
  waiting?: AutomationRunWaiting
}

/** What this version stores and sends, with the fields older hosts omit. */
export type SentAutomationRun = AutomationRun &
  Required<Pick<AutomationRun, 'precheckResult' | 'terminalPaneKey' | 'terminalPtyId'>>

export type AutomationRunSetupSkippedReason = 'setup-changed'

type DeepReadonly<T> = T extends readonly (infer U)[]
  ? readonly DeepReadonly<U>[]
  : T extends object
    ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
    : T

/** Deep-readonly view returned by store run readers so untracked in-place mutations fail typecheck. */
export type ReadonlyAutomationRun = DeepReadonly<AutomationRun>

/** A bounded history response; older hosts may continue returning `runs` only. */
export type AutomationRunsPage = {
  runs: readonly ReadonlyAutomationRun[]
  nextCursor: string | null
}

export type AutomationDispatchResult = Pick<
  AutomationRun,
  'handledInTurn' | 'notStarted' | 'retryableStartFailure'
> & {
  runId: string
  /** When set, the update requires the target run to belong to this automation. */
  expectedAutomationId?: string
  /** Cancel semantics: already-final runs are ignored; non-dispatched active runs throw. */
  cancel?: true
  sessionKind?: 'terminal' | 'chat'
  chatSessionId?: string | null
  status: AutomationRunStatus
  workspaceId?: string | null
  workspaceDisplayName?: string | null
  terminalSessionId?: string | null
  terminalPaneKey?: string | null
  terminalPtyId?: string | null
  outputSnapshot?: AutomationRunOutputSnapshot | null
  precheckResult?: AutomationPrecheckResult | null
  usage?: AutomationRunUsage | null
  error?: string | null
  errorCode?: string | null
  errorParams?: Record<string, string | number> | null
  providerDetail?: string | null
  /** With `dispatched`: when the agent was handed the run, if not now. */
  dispatchedAt?: number
  /** Dispatch-start time, set once the launch produced a terminal or session; kept once recorded. */
  launchedAt?: number
  setupSkippedReason?: AutomationRunSetupSkippedReason
  setupSkippedContent?: SetupTrustMismatch
  session?: AutomationRunSessionState
  /** A terminal or session write over an outcome read earlier: a final outcome or output recorded
   *  since stands, and the write's other fields still apply. */
  yieldsToFinal?: true
}

/** Merge durable pre-start failure flags onto a run update; late results never flip a cancelled run to retryable. */
export function runStartFailureFlags(
  result: Pick<AutomationDispatchResult, 'notStarted' | 'retryableStartFailure'>,
  current: Pick<AutomationRun, 'error' | 'notStarted' | 'retryableStartFailure'>
): Pick<AutomationRun, 'notStarted' | 'retryableStartFailure'> {
  const cancelled = current.error === AUTOMATION_RUN_CANCELLED_ERROR
  return {
    ...((!cancelled && result.notStarted) || current.notStarted
      ? { notStarted: true as const }
      : {}),
    ...((!cancelled && result.retryableStartFailure) || current.retryableStartFailure
      ? { retryableStartFailure: true as const }
      : {})
  }
}

/** Launch evidence is durable (the first launch time survives later rewrites); a result's session
 *  timer state replaces the saved one. */
export function durableDispatchFields(
  result: Pick<AutomationDispatchResult, 'launchedAt' | 'session'>,
  current: Pick<AutomationRun, 'launchedAt' | 'session'>
): Pick<AutomationRun, 'launchedAt' | 'session'> {
  const launchedAt = current.launchedAt ?? result.launchedAt
  // A closed session never reopens, so a timer write read before its close can't undo it.
  const reopens = current.session?.phase === 'closed' && result.session?.phase !== 'closed'
  return {
    ...(launchedAt !== undefined ? { launchedAt } : {}),
    ...(result.session && !reopens ? { session: result.session } : {})
  }
}
