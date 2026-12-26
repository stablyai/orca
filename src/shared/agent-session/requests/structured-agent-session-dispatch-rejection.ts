import {
  isSubmissionRejectionKind,
  readAgentSessionFailureFact,
  type SubmissionRejectionKind
} from '../failures/agent-session-failure'
import type { AgentSessionWireRefusalCode } from '../failures/agent-session-wire-refusals'
import type { AgentJournalSubmission } from '../journal/agent-session-journal-types'
// Rejected proves non-delivery. The host writes printable legacy reason plus typed rejection via agentSessionFailureWords;
// classifyDispatchRejection owns interpretation. Rejected is terminal: Retry rotates message ID because the old ID never redelivers.

/** Bare marker is hidden by released clients; log the error separately. Older hosts append : <error>. */
export const DISPATCH_REJECTED_WRITE_FAILED = 'provider_write_failed'

/** Both provider-specific strings already exist in durable journals; replacing them would relabel saved rows. */
export const DISPATCH_REJECTED_QUEUE_FULL = 'claude structured dispatch queue is full'
export const DISPATCH_REJECTED_CODEX_QUEUE_FULL = 'codex structured dispatch queue is full'

/** The provider confirmed a queued frame was withdrawn before execution. */
export const DISPATCH_REJECTED_CANCELLED = 'provider_cancelled_before_start'

/** Read-only restart marker; new hosts write a sentence because released clients print it raw. */
export const DISPATCH_REJECTED_HOST_RESTARTED = 'host_restarted_before_delivery'

/** Read-only legacy marker: provider closed before handover. */
export const DISPATCH_REJECTED_PROVIDER_CLOSED = 'provider_closed_before_delivery'

/** Read-only legacy restart guess: message absent from provider history. */
export const DISPATCH_REJECTED_NOT_DELIVERED = 'not_delivered'

/** Legacy transport-marker reader; use isWriteFailureSubmission or the classifier, not provider prose. */
function dispatchRejectionWasTransportWriteFailure(reason: string | null | undefined): boolean {
  return (
    reason === DISPATCH_REJECTED_WRITE_FAILED ||
    reason?.startsWith(`${DISPATCH_REJECTED_WRITE_FAILED}: `) === true
  )
}

/**
 * What a rejection means for the chat, whatever wrote it:
 * - `withdrawn`: the user's Stop took it back; nothing failed.
 * - `undelivered`: accepted, then never handed over (Orca restarted, the chat closed, the provider
 *   never took it or stopped first).
 * - `startFailed`: the agent it waited on did not start.
 * - `content`: the provider, or Orca's check of the message, refused this payload.
 * - `transport`: Orca could not hand it over.
 */
export type DispatchRejectionCategory =
  | 'withdrawn'
  | 'undelivered'
  | 'startFailed'
  | 'content'
  | 'transport'

export type DispatchRejectionClassification = {
  category: DispatchRejectionCategory
  /** Failure verdict only when the user was failed; lifecycle withdrawals/restarts may be undelivered without failure. */
  verdict: 'failure' | null
  /** Absent for untyped legacy prose or a typed fact this build cannot interpret. */
  kind?: SubmissionRejectionKind
}

const KIND_CATEGORY = {
  cancelled: 'withdrawn',
  hostRestarted: 'undelivered',
  chatClosed: 'undelivered',
  notDelivered: 'undelivered',
  unconfirmed: 'undelivered',
  providerExited: 'undelivered',
  pluginInputRequired: 'undelivered',
  hostStopped: 'undelivered',
  providerStartFailed: 'startFailed',
  savedConversationMissing: 'startFailed',
  claudeBackgroundSessionOwned: 'startFailed',
  startFailed: 'startFailed',
  notSignedIn: 'startFailed',
  antigravityAuthUnreachable: 'startFailed',
  cliMissing: 'startFailed',
  historyTooLarge: 'startFailed',
  managedAccountEnvOverride: 'startFailed',
  accountSwitchInProgress: 'startFailed',
  managedAccountUnsupported: 'startFailed',
  launchFolderMissing: 'startFailed',
  historyInOtherAccount: 'startFailed',
  claudeAccountFolderMissing: 'startFailed',
  claudeAccountSetupFailed: 'startFailed',
  claudeAccountBindingUnavailable: 'startFailed',
  codexSystemHomeMissing: 'startFailed',
  agentCommandNotRunnable: 'startFailed',
  runtimeNotInstalled: 'startFailed',
  autoPermissionUnavailable: 'startFailed',
  fullAccessAsRoot: 'startFailed',
  botToolsNeedStatusHooks: 'startFailed',
  botToolsGatewayOutdated: 'startFailed',
  launchPreparationFailed: 'startFailed',
  conversationOpenInTerminal: 'startFailed',
  conversationOpenElsewhere: 'startFailed',
  conversationHeldByOrcaServer: 'startFailed',
  restartFailed: 'startFailed',
  agentSwitchFailed: 'startFailed',
  providerRejected: 'content',
  contextFull: 'content',
  modelUnavailable: 'startFailed',
  modelNotSelected: 'content',
  claudeEffortInvalid: 'content',
  attachmentInvalid: 'content',
  attachmentUnreadable: 'content',
  emptyMessage: 'content',
  commandUnavailable: 'content',
  commandRefused: 'content',
  queueFull: 'transport',
  writeFailed: 'transport',
  hostFault: 'transport',
  hostDiskFull: 'transport'
} satisfies Record<SubmissionRejectionKind, DispatchRejectionCategory>

/** Exhaustive kind placement; null means no failure verdict. */
const KIND_VERDICT = {
  cancelled: null,
  hostRestarted: null,
  chatClosed: null,
  notDelivered: null,
  unconfirmed: null,
  providerExited: 'failure',
  pluginInputRequired: 'failure',
  providerStartFailed: 'failure',
  savedConversationMissing: 'failure',
  claudeBackgroundSessionOwned: 'failure',
  startFailed: 'failure',
  notSignedIn: 'failure',
  antigravityAuthUnreachable: 'failure',
  cliMissing: 'failure',
  historyTooLarge: 'failure',
  managedAccountEnvOverride: 'failure',
  accountSwitchInProgress: 'failure',
  managedAccountUnsupported: 'failure',
  launchFolderMissing: 'failure',
  historyInOtherAccount: 'failure',
  claudeAccountFolderMissing: 'failure',
  claudeAccountSetupFailed: 'failure',
  claudeAccountBindingUnavailable: 'failure',
  codexSystemHomeMissing: 'failure',
  agentCommandNotRunnable: 'failure',
  runtimeNotInstalled: 'failure',
  autoPermissionUnavailable: 'failure',
  fullAccessAsRoot: 'failure',
  botToolsNeedStatusHooks: 'failure',
  botToolsGatewayOutdated: 'failure',
  launchPreparationFailed: 'failure',
  conversationOpenInTerminal: 'failure',
  conversationOpenElsewhere: 'failure',
  conversationHeldByOrcaServer: 'failure',
  restartFailed: 'failure',
  agentSwitchFailed: 'failure',
  providerRejected: 'failure',
  contextFull: 'failure',
  modelUnavailable: 'failure',
  modelNotSelected: 'failure',
  claudeEffortInvalid: 'failure',
  attachmentInvalid: 'failure',
  attachmentUnreadable: 'failure',
  emptyMessage: 'failure',
  commandUnavailable: 'failure',
  commandRefused: 'failure',
  queueFull: 'failure',
  writeFailed: 'failure',
  hostFault: 'failure',
  hostDiskFull: 'failure',
  // Orca stopped a start that hung: the agent failed.
  hostStopped: 'failure'
} satisfies Record<SubmissionRejectionKind, 'failure' | null>

const LEGACY_MARKER_KINDS: ReadonlyMap<string, SubmissionRejectionKind> = new Map([
  [DISPATCH_REJECTED_CANCELLED, 'cancelled'],
  [DISPATCH_REJECTED_HOST_RESTARTED, 'hostRestarted'],
  [DISPATCH_REJECTED_PROVIDER_CLOSED, 'chatClosed'],
  [DISPATCH_REJECTED_QUEUE_FULL, 'queueFull'],
  [DISPATCH_REJECTED_CODEX_QUEUE_FULL, 'queueFull'],
  [DISPATCH_REJECTED_NOT_DELIVERED, 'notDelivered']
])

function legacyMarkerKind(reason: string | null): SubmissionRejectionKind | undefined {
  if (dispatchRejectionWasTransportWriteFailure(reason)) {
    return 'writeFailed'
  }
  return reason === null ? undefined : LEGACY_MARKER_KINDS.get(reason)
}

/** Typed facts outrank prose; unknown facts prove non-delivery without a failure verdict.
 * Without facts, interpret legacy markers; other older-host/provider sentences remain content failures. */
export function classifyDispatchRejection(
  submission: Pick<AgentJournalSubmission, 'reason'> & { rejection?: unknown }
): DispatchRejectionClassification {
  const { rejection } = submission
  const factKind = readAgentSessionFailureFact(rejection)?.kind
  if (typeof rejection === 'object' && rejection !== null && !isSubmissionRejectionKind(factKind)) {
    // Unknown facts prove non-delivery but cannot establish a content failure.
    return { category: 'undelivered', verdict: null }
  }
  const kind = isSubmissionRejectionKind(factKind) ? factKind : legacyMarkerKind(submission.reason)
  if (!kind) {
    return { category: 'content', verdict: 'failure' }
  }
  return { category: KIND_CATEGORY[kind], verdict: KIND_VERDICT[kind], kind }
}

/** Withdrawn before running; only an explicit user resend may deliver it. */
export function dispatchWasWithdrawn(
  submission: Pick<AgentJournalSubmission, 'dispatchState' | 'reason' | 'rejection'> | undefined
): boolean {
  return (
    submission?.dispatchState === 'rejected' &&
    classifyDispatchRejection(submission).category === 'withdrawn'
  )
}

const RETRYABLE_START_REJECTION_KINDS: ReadonlySet<SubmissionRejectionKind> = new Set([
  'hostRestarted',
  'notDelivered',
  'providerExited',
  'hostStopped',
  'providerStartFailed',
  'startFailed',
  'antigravityAuthUnreachable',
  'accountSwitchInProgress',
  'launchPreparationFailed',
  'conversationOpenElsewhere',
  'conversationHeldByOrcaServer',
  'restartFailed',
  'agentSwitchFailed',
  'queueFull',
  'writeFailed',
  'hostFault',
  'hostDiskFull'
])

/** Another writer holds the conversation: once handed over, not a failed start of this chat. */
const WRITER_CONFLICT_KINDS: ReadonlySet<SubmissionRejectionKind> = new Set([
  'conversationOpenElsewhere',
  'conversationHeldByOrcaServer'
])

const RETRYABLE_WIRE_REFUSAL_CODES: ReadonlySet<AgentSessionWireRefusalCode> = new Set([
  'agent_session_ownership_unknown',
  'agent_session_checkpoint_stale',
  'execution_owner_reconciling',
  'agent_session_owner_restart_failed',
  'agent_session_operation_capacity'
])

/** Whether a structured-session wire refusal represents a transient start/ownership failure. */
export function wireRefusalIsTransientStartFailure(refusal: {
  code: AgentSessionWireRefusalCode
}): boolean {
  return RETRYABLE_WIRE_REFUSAL_CODES.has(refusal.code)
}

/** A start refusal whose typed reason names a start that cannot succeed until something changes. */
export function startRefusalIsFinal(refusal: { code: string; details?: object }): boolean {
  const reason = refusal.details && 'reason' in refusal.details ? refusal.details.reason : undefined
  return (
    refusal.code === 'agent_session_operation_invalid' &&
    isSubmissionRejectionKind(reason) &&
    KIND_CATEGORY[reason] === 'startFailed' &&
    (!RETRYABLE_START_REJECTION_KINDS.has(reason) || 'wslOffline' in (refusal.details ?? {}))
  )
}

/** Whether a typed refusal fact represents a transient start/transport failure (not withdrawn, content, or permanent config). */
export function refusalIsTransientStartFailure(rejection: unknown): boolean {
  const fact = readAgentSessionFailureFact(rejection)
  return (
    isSubmissionRejectionKind(fact?.kind) &&
    RETRYABLE_START_REJECTION_KINDS.has(fact.kind) &&
    !fact.wslOffline
  )
}

/** Proven non-delivery caused by a transient start/transport failure that may succeed once the chat recovers. */
export function dispatchRejectedByTransientStartFailure(
  submission:
    | Pick<AgentJournalSubmission, 'dispatchState' | 'reason' | 'rejection' | 'handedOverAt'>
    | undefined
): boolean {
  if (submission?.dispatchState !== 'rejected') {
    return false
  }
  const { kind } = classifyDispatchRejection(submission)
  if (kind === undefined || !RETRYABLE_START_REJECTION_KINDS.has(kind)) {
    return false
  }
  // Only a move brings an offline WSL project back, so sending again can't land.
  if (readAgentSessionFailureFact(submission.rejection)?.wslOffline) {
    return false
  }
  return !WRITER_CONFLICT_KINDS.has(kind) || submission.handedOverAt === undefined
}

/** Generic start kinds whose own retry the agent's final answer, bad arguments or install overrule. */
const GENERIC_START_REJECTION_KINDS: ReadonlySet<SubmissionRejectionKind> = new Set([
  'providerStartFailed',
  'startFailed',
  'restartFailed',
  'agentSwitchFailed',
  'launchPreparationFailed'
])

/** Mail's reading of a rejected send: `true` a later send may land, `false` the chat's agent cannot
 *  start until something changes, absent for anything else (content, withdrawal). Typed facts only. */
export function mailRejectionRetry(
  submission: Pick<
    AgentJournalSubmission,
    'dispatchState' | 'reason' | 'rejection' | 'handedOverAt'
  >
): { retryable?: boolean } {
  if (submission.dispatchState !== 'rejected') {
    return {}
  }
  const { category, kind } = classifyDispatchRejection(submission)
  const fact = readAgentSessionFailureFact(submission.rejection)
  const final =
    kind !== undefined &&
    GENERIC_START_REJECTION_KINDS.has(kind) &&
    (fact?.startFinal === true ||
      fact?.argumentProblem !== undefined ||
      'agentInstallation' in (fact?.refusal?.details ?? {}))
  if (!final && dispatchRejectedByTransientStartFailure(submission)) {
    return { retryable: true }
  }
  // A writer conflict after handover is not the chat's start failing: later mail still goes.
  return category === 'startFailed' && !(kind && WRITER_CONFLICT_KINDS.has(kind))
    ? { retryable: false }
    : {}
}

/** Read write failure even on legacy journals that kept this marker under dispatchState unknown. */
export function isWriteFailureSubmission(
  submission: Pick<AgentJournalSubmission, 'reason' | 'rejection'>
): boolean {
  return (
    readAgentSessionFailureFact(submission.rejection)?.kind === 'writeFailed' ||
    dispatchRejectionWasTransportWriteFailure(submission.reason)
  )
}
