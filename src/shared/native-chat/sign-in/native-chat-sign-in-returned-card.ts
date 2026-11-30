import type { AgentJournalSubmission } from '../../agent-session/journal/agent-session-journal-types'
import { classifyDispatchRejection } from '../../agent-session/requests/structured-agent-session-dispatch-rejection'
import type { QueuedMessageCard } from '../../agent-session/view/structured-agent-session-queued-cards'
import { isNativeChatSignInFailureKind } from './native-chat-sign-in-state'

export type ReturnedCardRefusalWatermark = {
  /** Strictly per-card highest observed sign-in rejection `submittedSequence`. */
  highestSubmittedSequence: number
  attemptCount: number
  pendingLocalEdge: boolean
}

export type ReturnedCardRefusalResolution = {
  token: string
  watermark: ReturnedCardRefusalWatermark
  maxSignInSeq: number
  isNewRefusal: boolean
  reconciledLocalEdge: boolean
  countedInFlightSend: boolean
}

export function isSignInLaunchFailure(input: {
  lifecycle: string | null
  failureReason: string | undefined
  isOtherFolder: boolean
  hasWslHostOffer: boolean
  hasLoginCommand: boolean
}): boolean {
  return (
    input.lifecycle === 'failed' &&
    isNativeChatSignInFailureKind(input.failureReason, input.hasLoginCommand) &&
    !input.isOtherFolder &&
    !input.hasWslHostOffer
  )
}

export function isSignInReturnedCard(
  card: QueuedMessageCard | undefined,
  hasLoginCommand: boolean
): boolean {
  if (!card || card.state !== 'returned' || card.hold !== 'returned') {
    return false
  }
  const { kind } = classifyDispatchRejection({
    reason: card.returnedReason ?? null,
    rejection: card.returnedRejection
  })
  return isNativeChatSignInFailureKind(kind, hasLoginCommand)
}

export function highestSignInSubmissionSeq(
  submissions: readonly AgentJournalSubmission[],
  hasLoginCommand: boolean,
  cardId?: string
): number {
  let maxSeq = Number.NEGATIVE_INFINITY
  for (const sub of submissions) {
    if (
      sub.dispatchState !== 'rejected' ||
      (cardId !== undefined &&
        sub.queuedMessageId !== cardId &&
        sub.keptAsQueuedMessageId !== cardId &&
        sub.clientMessageId !== cardId)
    ) {
      continue
    }
    const { kind } = classifyDispatchRejection({ reason: sub.reason, rejection: sub.rejection })
    if (
      isNativeChatSignInFailureKind(kind, hasLoginCommand) &&
      typeof sub.submittedSequence === 'number' &&
      sub.submittedSequence > maxSeq
    ) {
      maxSeq = sub.submittedSequence
    }
  }
  return maxSeq
}

/**
 * Pairs a sign-in-classified returned card against THAT card's sign-in-classified rejected
 * submissions, reconciling local `'send' -> null` edges and journal arrivals in BOTH orders
 * (including out-of-order arrivals after an unrelated card raised the scope floor, C4-F1).
 */
export function resolveReturnedCardRefusal(
  messageId: string,
  submissions: readonly AgentJournalSubmission[],
  prev: ReturnedCardRefusalWatermark | undefined,
  localSendJustReturned: boolean,
  hasLoginCommand = false,
  localSendAlreadyAccounted = false,
  clearPendingLocalEdge = false,
  scopeSequenceFloor = Number.NEGATIVE_INFINITY,
  inFlightBaselineSeq?: number
): ReturnedCardRefusalResolution {
  const maxSignInSeq = highestSignInSubmissionSeq(submissions, hasLoginCommand, messageId)
  const hasNewInFlightSubmission =
    inFlightBaselineSeq !== undefined && maxSignInSeq > inFlightBaselineSeq

  if (prev === undefined) {
    const countLocal = localSendJustReturned && !localSendAlreadyAccounted
    const reconciledInSameRender =
      countLocal &&
      (inFlightBaselineSeq !== undefined
        ? hasNewInFlightSubmission
        : maxSignInSeq > scopeSequenceFloor)
    const countedWhileSending =
      !countLocal && hasNewInFlightSubmission && !localSendAlreadyAccounted
    const fired = countLocal || countedWhileSending
    const watermark: ReturnedCardRefusalWatermark = {
      highestSubmittedSequence: maxSignInSeq,
      attemptCount: fired ? 1 : 0,
      pendingLocalEdge: countLocal && !reconciledInSameRender
    }
    return {
      token: `queue:${messageId}:attempt:${watermark.attemptCount}`,
      watermark,
      maxSignInSeq,
      isNewRefusal: fired,
      reconciledLocalEdge: reconciledInSameRender,
      countedInFlightSend: countedWhileSending
    }
  }

  let highestSubmittedSequence = prev.highestSubmittedSequence
  let attemptCount = prev.attemptCount
  let pendingLocalEdge = clearPendingLocalEdge ? false : prev.pendingLocalEdge
  let isNewRefusal = false
  let reconciledLocalEdge = false
  let countedInFlightSend = false

  if (localSendJustReturned && !localSendAlreadyAccounted) {
    attemptCount += 1
    pendingLocalEdge = true
    isNewRefusal = true
  }

  if (maxSignInSeq > highestSubmittedSequence) {
    highestSubmittedSequence = maxSignInSeq
    if (pendingLocalEdge) {
      pendingLocalEdge = false
      reconciledLocalEdge = true
    } else if (hasNewInFlightSubmission && !localSendAlreadyAccounted) {
      // Strictly newer than THIS card's own send baseline: proves THIS send failed even if out-of-order.
      attemptCount += 1
      isNewRefusal = true
      countedInFlightSend = true
    } else if (maxSignInSeq > scopeSequenceFloor) {
      attemptCount += 1
      isNewRefusal = true
    }
  }

  return {
    token: `queue:${messageId}:attempt:${attemptCount}`,
    watermark: { highestSubmittedSequence, attemptCount, pendingLocalEdge },
    maxSignInSeq,
    isNewRefusal,
    reconciledLocalEdge,
    countedInFlightSend
  }
}
