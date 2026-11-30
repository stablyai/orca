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

export type ReturnedCardRefusalWatermark = {
  /** Monotonic ordering watermark for the latched submission so pruning never regresses. */
  submittedSequence: number
  submittedAt: number
  resolvedAt: number
  clientMessageId: string
  /** Edge counter bumped on local `pending(messageId)` `'send' -> null` while still returned. */
  localSendEdge: number
}

export type ReturnedCardRefusalResolution = {
  token: string
  watermark: ReturnedCardRefusalWatermark
  /** True only when an unambiguously newer refusal was observed compared to `prev`. */
  isNewRefusal: boolean
}

function compareWatermark(
  a: Pick<
    ReturnedCardRefusalWatermark,
    'submittedSequence' | 'submittedAt' | 'resolvedAt' | 'clientMessageId'
  >,
  b: Pick<
    ReturnedCardRefusalWatermark,
    'submittedSequence' | 'submittedAt' | 'resolvedAt' | 'clientMessageId'
  >
): number {
  if (a.submittedSequence !== b.submittedSequence) {
    return a.submittedSequence - b.submittedSequence
  }
  if (a.submittedAt !== b.submittedAt) {
    return a.submittedAt - b.submittedAt
  }
  if (a.resolvedAt !== b.resolvedAt) {
    return a.resolvedAt - b.resolvedAt
  }
  if (a.clientMessageId === b.clientMessageId) {
    return 0
  }
  return a.clientMessageId > b.clientMessageId ? 1 : -1
}

/**
 * Pairs a returned queued card against rejected submissions via `queuedMessageId`,
 * `keptAsQueuedMessageId`, or `clientMessageId`, retaining a monotonic ordering watermark so
 * submission pruning or out-of-order snapshots never regress to an older refusal.
 */
export function resolveReturnedCardRefusal(
  messageId: string,
  submissions: readonly AgentJournalSubmission[],
  prev: ReturnedCardRefusalWatermark | undefined,
  localSendJustReturned: boolean
): ReturnedCardRefusalResolution {
  let best:
    | Pick<
        ReturnedCardRefusalWatermark,
        'submittedSequence' | 'submittedAt' | 'resolvedAt' | 'clientMessageId'
      >
    | undefined

  for (const sub of submissions) {
    if (sub.dispatchState !== 'rejected') {
      continue
    }
    if (
      sub.queuedMessageId !== messageId &&
      sub.keptAsQueuedMessageId !== messageId &&
      sub.clientMessageId !== messageId
    ) {
      continue
    }
    const candidate = {
      submittedSequence: sub.submittedSequence ?? -1,
      submittedAt: sub.submittedAt,
      resolvedAt: sub.resolvedAt ?? -1,
      clientMessageId: sub.clientMessageId
    }
    if (!best || compareWatermark(candidate, best) > 0) {
      best = candidate
    }
  }

  const prevEdge = prev?.localSendEdge ?? 0
  const nextEdge = localSendJustReturned ? prevEdge + 1 : prevEdge

  // Monotonic watermark: keep `prev` if pruning/out-of-order delivery only shows older submissions.
  let chosen = best
  if (prev && prev.clientMessageId !== '') {
    if (!chosen || compareWatermark(chosen, prev) <= 0) {
      chosen = prev
    }
  }

  const watermark: ReturnedCardRefusalWatermark = {
    submittedSequence: chosen?.submittedSequence ?? -1,
    submittedAt: chosen?.submittedAt ?? -1,
    resolvedAt: chosen?.resolvedAt ?? -1,
    clientMessageId: chosen?.clientMessageId ?? '',
    localSendEdge: nextEdge
  }

  const isNewRefusal =
    prev !== undefined &&
    (watermark.clientMessageId !== prev.clientMessageId ||
      watermark.localSendEdge > prev.localSendEdge)

  const token = `queue:${messageId}:${watermark.clientMessageId || 'none'}:${watermark.localSendEdge}`
  return { token, watermark, isNewRefusal }
}

export type SignInSendTarget =
  | {
      kind: 'retryLaunch'
      hasFirstMessage: boolean
      disabled: boolean
      disabledReason: string | null
    }
  | {
      kind: 'steerHeldCard'
      messageId: string
      disabled: boolean
      disabledReason: string | null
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
    const disabled = sendBlockedReason !== null || anyStopping || launch.starting
    return {
      kind: 'retryLaunch',
      hasFirstMessage: launch.hasFirstMessage,
      disabled,
      disabledReason: sendBlockedReason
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
  const disabled = sendBlockedReason !== null || anyStopping || launch.starting || inFlight
  return {
    kind: 'steerHeldCard',
    messageId: head.messageId,
    disabled,
    disabledReason: sendBlockedReason
  }
}
