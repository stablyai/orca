import type { AgentSessionFailureFact } from '../../agent-session/failures/agent-session-failure'
import { readWholeAgentSessionFailureFact } from '../../agent-session/failures/agent-session-failure'
import { isRootAgentJournalItem } from '../../agent-session/journal/agent-session-journal-producer'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../agent-session/journal/agent-session-journal-types'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../agent-session/lifecycle/records/agent-session-turn-record'
import { classifyDispatchRejection } from '../../agent-session/requests/structured-agent-session-dispatch-rejection'
import { isStructuredAgentSessionCommandEntry } from '../../agent-session/requests/structured-agent-session-command-entry'
import type { QueuedMessageCard } from '../../agent-session/view/structured-agent-session-queued-cards'
import { agentTurnVerdict } from '../../agent-status/lifecycle/agent-turn-outcome'

const SIGN_IN_FAILURE_KINDS: ReadonlySet<string> = new Set([
  'notSignedIn',
  'claudeAccountFolderMissing'
])

/** Failure kinds fixable by sign-in (including `modelNotSelected` when the agent uses `/login`). */
export function isNativeChatSignInFailureKind(
  kind: string | undefined,
  hasLoginCommand = false
): boolean {
  return (
    kind !== undefined &&
    (SIGN_IN_FAILURE_KINDS.has(kind) || (kind === 'modelNotSelected' && hasLoginCommand))
  )
}

function openedByCommand(
  items: readonly AgentJournalRenderItem[],
  index: number,
  userItemId: string | undefined
): boolean {
  if (userItemId === undefined) {
    return false
  }
  for (let back = index - 1; back >= 0; back -= 1) {
    const item = items[back]!
    if (item.itemId === userItemId) {
      return isStructuredAgentSessionCommandEntry(item.body)
    }
    if (item.body.kind === 'turn' && isRootAgentJournalItem(item)) {
      return false
    }
  }
  return false
}

export type UnresolvedSignInFailureRow = {
  itemId: string
  sequence: number
  fact?: AgentSessionFailureFact
  kind: string
}

/**
 * Walks `structureRows` (from `rowsBesideStreamedText`) backward until the latest successful
 * non-command turn and returns the newest unresolved sign-in failure row (status row or rejected
 * user submission), or null if none.
 */
export function resolveLatestUnresolvedSignInFailureRow(
  structureRows: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[],
  hasLoginCommand: boolean
): UnresolvedSignInFailureRow | null {
  let latestSuccessSequence = Number.NEGATIVE_INFINITY
  let latestStatus: UnresolvedSignInFailureRow | null = null

  for (let index = structureRows.length - 1; index >= 0; index -= 1) {
    const item = structureRows[index]!
    const turn = readAgentJournalTurn(item.body)
    if (
      turn &&
      isRootAgentJournalItem(item) &&
      agentTurnVerdict({ state: turn.state, outcome: readAgentJournalTurnOutcome(turn) }) ===
        'success' &&
      !openedByCommand(structureRows, index, turn.userItemId)
    ) {
      latestSuccessSequence = item.sequence
      break
    }
    if (!latestStatus && item.body.kind === 'status') {
      const fact = readWholeAgentSessionFailureFact(item.body.failure)
      if (fact && isNativeChatSignInFailureKind(fact.kind, hasLoginCommand)) {
        latestStatus = {
          itemId: item.itemId,
          sequence: item.sequence,
          fact,
          kind: fact.kind
        }
      }
    }
  }

  let latestRejectedSubmission: UnresolvedSignInFailureRow | null = null
  for (const sub of submissions) {
    if (sub.dispatchState !== 'rejected') {
      continue
    }
    const seq = sub.submittedSequence ?? Number.NEGATIVE_INFINITY
    if (seq < latestSuccessSequence) {
      continue
    }
    const classified = classifyDispatchRejection({
      reason: sub.reason,
      rejection: sub.rejection
    })
    if (!isNativeChatSignInFailureKind(classified.kind, hasLoginCommand)) {
      continue
    }
    if (
      latestRejectedSubmission === null ||
      seq > latestRejectedSubmission.sequence ||
      (seq === latestRejectedSubmission.sequence &&
        sub.clientMessageId > latestRejectedSubmission.itemId)
    ) {
      latestRejectedSubmission = {
        itemId: sub.clientMessageId,
        sequence: seq,
        fact: readWholeAgentSessionFailureFact(sub.rejection),
        kind: classified.kind!
      }
    }
  }

  if (latestStatus && latestRejectedSubmission) {
    return latestRejectedSubmission.sequence > latestStatus.sequence
      ? latestRejectedSubmission
      : latestStatus
  }
  return latestStatus ?? latestRejectedSubmission
}

export {
  advanceSignInRefusalTracker,
  isSignInLaunchFailure,
  isSignInReturnedCard,
  resolveReturnedCardRefusal,
  type ReturnedCardRefusalResolution,
  type ReturnedCardRefusalWatermark,
  type SignInRefusalTrackerInput,
  type SignInRefusalTrackerState
} from './native-chat-sign-in-refusal-tracker'

export type SignInSendDisabledReason =
  | { kind: 'blocked'; text: string }
  | { kind: 'stopping' }
  | { kind: 'starting' }
  | { kind: 'sending' }

export type SignInSendTarget =
  | {
      kind: 'retryLaunch'
      hasFirstMessage: boolean
      disabled: boolean
      disabledReason: SignInSendDisabledReason | null
    }
  | {
      kind: 'steerHeldCard'
      messageId: string
      disabled: boolean
      disabledReason: SignInSendDisabledReason | null
    }

export type SignInSendTargetInput = {
  launch: {
    lifecycle: string | null
    failureReason: string | undefined
    isOtherFolder: boolean
    hasWslHostOffer: boolean
    starting: boolean
    hasFirstMessage: boolean
  }
  queue: {
    cards: readonly QueuedMessageCard[]
    mailLeads: boolean
    queueCapable: boolean
    editingMessageId: string | undefined
    pendingForHead: string | null
    queuePending: string | null
    stopping: boolean
  }
  hasLoginCommand: boolean
  /** Combined host + install send-blocked reason (`hostSendGate.sendBlockedReason ?? install.sendBlockedReason`). */
  sendBlockedReason: string | null
  stopping: boolean
}

/**
 * Selects the single explicit Send/Retry target for the sign-in dock card.
 * Launch failure takes precedence over the queue; queue selection enforces global FIFO
 * (`!mailLeads` and `cards[0]` only) and omits unknown/unclassified legacy prose failures.
 */
export function selectSignInSendTarget(input: SignInSendTargetInput): SignInSendTarget | null {
  const { launch, queue, hasLoginCommand, sendBlockedReason, stopping } = input
  const anyStopping = stopping || queue.stopping

  if (
    launch.lifecycle === 'failed' &&
    isNativeChatSignInFailureKind(launch.failureReason, hasLoginCommand) &&
    !launch.isOtherFolder &&
    !launch.hasWslHostOffer
  ) {
    const disabledReason: SignInSendDisabledReason | null = sendBlockedReason
      ? { kind: 'blocked', text: sendBlockedReason }
      : anyStopping
        ? { kind: 'stopping' }
        : launch.starting
          ? { kind: 'starting' }
          : null
    return {
      kind: 'retryLaunch',
      hasFirstMessage: launch.hasFirstMessage,
      disabled: disabledReason !== null,
      disabledReason
    }
  }

  if (queue.mailLeads || !queue.queueCapable) {
    return null
  }
  const head = queue.cards[0]
  if (
    !head ||
    head.state !== 'returned' ||
    head.hold !== 'returned' ||
    head.waitsForAgent === true ||
    queue.editingMessageId === head.messageId
  ) {
    return null
  }
  const classified = classifyDispatchRejection({
    reason: head.returnedReason ?? null,
    rejection: head.returnedRejection
  })
  // Unknown or untyped legacy prose yields `kind === undefined` -> omit Send target.
  if (!isNativeChatSignInFailureKind(classified.kind, hasLoginCommand)) {
    return null
  }
  const inFlight = queue.pendingForHead !== null || queue.queuePending !== null
  const disabledReason: SignInSendDisabledReason | null = sendBlockedReason
    ? { kind: 'blocked', text: sendBlockedReason }
    : anyStopping
      ? { kind: 'stopping' }
      : launch.starting
        ? { kind: 'starting' }
        : inFlight
          ? { kind: 'sending' }
          : null
  return {
    kind: 'steerHeldCard',
    messageId: head.messageId,
    disabled: disabledReason !== null,
    disabledReason
  }
}
