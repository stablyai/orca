import type { AgentJournalSubmission } from '../../agent-session/journal/agent-session-journal-types'
import { classifyDispatchRejection } from '../../agent-session/requests/structured-agent-session-dispatch-rejection'
import type { QueuedMessageCard } from '../../agent-session/view/structured-agent-session-queued-cards'
import { isNativeChatSignInFailureKind } from './native-chat-sign-in-failure-kind'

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

export function deleteFromMap<T>(map: ReadonlyMap<string, T>, key: string): ReadonlyMap<string, T> {
  if (!map.has(key)) {
    return map
  }
  const next = new Map(map)
  next.delete(key)
  return next
}

export function deleteFromSet(set: ReadonlySet<string>, key: string): ReadonlySet<string> {
  if (!set.has(key)) {
    return set
  }
  const next = new Set(set)
  next.delete(key)
  return next
}

export function pruneMapByActiveIds<T>(
  map: ReadonlyMap<string, T>,
  keepSet: ReadonlySet<string>
): ReadonlyMap<string, T> {
  for (const key of map.keys()) {
    if (!keepSet.has(key)) {
      const next = new Map<string, T>()
      for (const [k, v] of map) {
        if (keepSet.has(k)) {
          next.set(k, v)
        }
      }
      return next
    }
  }
  return map
}

export function pruneSetByActiveIds(
  set: ReadonlySet<string>,
  keepSet: ReadonlySet<string>
): ReadonlySet<string> {
  for (const key of set) {
    if (!keepSet.has(key)) {
      const next = new Set<string>()
      for (const k of set) {
        if (keepSet.has(k)) {
          next.add(k)
        }
      }
      return next
    }
  }
  return set
}

export function isSubmissionSettledWithoutRejection(
  sub: AgentJournalSubmission,
  cardId: string
): boolean {
  if (
    sub.queuedMessageId !== cardId &&
    sub.keptAsQueuedMessageId !== cardId &&
    sub.clientMessageId !== cardId
  ) {
    return false
  }
  return sub.dispatchState !== 'rejected' && sub.resolvedAt !== null
}

export function buildKeepCardIdSet(input: {
  activeCardIds: readonly string[]
  inFlightPendingIds: readonly string[] | undefined
  localSendBaselineSeq: ReadonlyMap<string, number>
  submissions: readonly AgentJournalSubmission[]
}): ReadonlySet<string> {
  const keepSet = new Set(input.activeCardIds)
  if (input.inFlightPendingIds !== undefined) {
    for (const id of input.inFlightPendingIds) {
      keepSet.add(id)
    }
  } else {
    for (const id of input.localSendBaselineSeq.keys()) {
      if (!input.submissions.some((sub) => isSubmissionSettledWithoutRejection(sub, id))) {
        keepSet.add(id)
      }
    }
  }
  for (const sub of input.submissions) {
    if (sub.dispatchState !== 'rejected' && sub.resolvedAt === null) {
      if (sub.queuedMessageId) {
        keepSet.add(sub.queuedMessageId)
      }
      if (sub.keptAsQueuedMessageId) {
        keepSet.add(sub.keptAsQueuedMessageId)
      }
    }
  }
  return keepSet
}

function collectInitialCountedEventIds(
  submissions: readonly AgentJournalSubmission[],
  unresolvedRowItemId: string | null,
  hasLoginCommand: boolean
): ReadonlySet<string> {
  const initialEvents = new Set<string>()
  for (const sub of submissions) {
    if (sub.dispatchState !== 'rejected') {
      continue
    }
    const { kind } = classifyDispatchRejection({ reason: sub.reason, rejection: sub.rejection })
    if (isNativeChatSignInFailureKind(kind, hasLoginCommand)) {
      initialEvents.add(sub.clientMessageId)
    }
  }
  if (unresolvedRowItemId !== null) {
    initialEvents.add(unresolvedRowItemId)
  }
  return initialEvents
}

export function seedInitialTrackerMaps(
  cards: readonly { card: QueuedMessageCard; pending: string | null }[],
  submissions: readonly AgentJournalSubmission[],
  unresolvedRowItemId: string | null,
  hasLoginCommand: boolean
): {
  watermarks: ReadonlyMap<string, ReturnedCardRefusalWatermark>
  prevHeadPending: ReadonlyMap<string, string | null>
  localSendBaselineSeq: ReadonlyMap<string, number>
  countedEventIds: ReadonlySet<string>
} {
  const prevHeadPending = new Map<string, string | null>()
  const localSendBaselineSeq = new Map<string, number>()
  const watermarks = new Map<string, ReturnedCardRefusalWatermark>()
  for (const { card, pending } of cards) {
    const id = card.messageId
    const cardMax = highestSignInSubmissionSeq(submissions, hasLoginCommand, id)
    prevHeadPending.set(id, pending)
    if (pending === 'send') {
      localSendBaselineSeq.set(id, cardMax)
    }
    if (isSignInReturnedCard(card, hasLoginCommand)) {
      watermarks.set(id, {
        highestSubmittedSequence: cardMax,
        attemptCount: 0,
        pendingLocalEdge: false
      })
    }
  }
  return {
    watermarks,
    prevHeadPending,
    localSendBaselineSeq,
    countedEventIds: collectInitialCountedEventIds(
      submissions,
      unresolvedRowItemId,
      hasLoginCommand
    )
  }
}
