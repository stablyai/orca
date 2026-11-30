import type { AgentJournalSubmission } from '../../agent-session/journal/agent-session-journal-types'
import { classifyDispatchRejection } from '../../agent-session/requests/structured-agent-session-dispatch-rejection'
import type { QueuedMessageCard } from '../../agent-session/view/structured-agent-session-queued-cards'
import { isNativeChatSignInFailureKind } from './native-chat-sign-in-state'

export type ReturnedCardRefusalWatermark = {
  /** Strictly per-card highest observed sign-in rejection `submittedSequence` (never polluted by other cards). */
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

function highestSignInSubmissionSeq(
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
 * submissions, reconciling local `'send' -> null` edges and journal arrivals in BOTH orders as ONE
 * attempt (C3-F1a + C3-F1b).
 */
export function resolveReturnedCardRefusal(
  messageId: string,
  submissions: readonly AgentJournalSubmission[],
  prev: ReturnedCardRefusalWatermark | undefined,
  localSendJustReturned: boolean,
  hasLoginCommand = false,
  localSendAlreadyAccounted = false,
  clearPendingLocalEdge = false,
  scopeSequenceFloor = Number.NEGATIVE_INFINITY
): ReturnedCardRefusalResolution {
  const maxSignInSeq = highestSignInSubmissionSeq(submissions, hasLoginCommand, messageId)

  if (prev === undefined) {
    const countLocal = localSendJustReturned && !localSendAlreadyAccounted
    const reconciledInSameRender = countLocal && maxSignInSeq > scopeSequenceFloor
    const watermark: ReturnedCardRefusalWatermark = {
      highestSubmittedSequence: maxSignInSeq,
      attemptCount: countLocal ? 1 : 0,
      pendingLocalEdge: countLocal && !reconciledInSameRender
    }
    return {
      token: `queue:${messageId}:attempt:${watermark.attemptCount}`,
      watermark,
      maxSignInSeq,
      isNewRefusal: countLocal,
      reconciledLocalEdge: reconciledInSameRender
    }
  }

  let highestSubmittedSequence = prev.highestSubmittedSequence
  let attemptCount = prev.attemptCount
  let pendingLocalEdge = clearPendingLocalEdge ? false : prev.pendingLocalEdge
  let isNewRefusal = false
  let reconciledLocalEdge = false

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
    reconciledLocalEdge
  }
}

export type SignInRefusalTrackerState = {
  scopeKey: string
  watermarks: ReadonlyMap<string, ReturnedCardRefusalWatermark>
  prevHeadPending: ReadonlyMap<string, string | null>
  /** Strictly per-card sign-in submission sequence recorded when `pending` entered `'send'`. */
  localSendBaselineSeq: ReadonlyMap<string, number>
  prevLaunchFailure: unknown
  prevLaunchStarting: boolean
  launchFailureSeq: number
  highestObservedSequence: number
  refusalSeq: number
  announcementId: number
  hasActiveSignInRefusal: boolean
}

export type SignInRefusalTrackerInput = {
  scopeKey: string
  launchLifecycle: string | null
  launchFailure: unknown
  launchFailureReason: string | undefined
  launchIsOtherFolder: boolean
  launchHasWslHostOffer: boolean
  launchStarting: boolean
  headCard: QueuedMessageCard | undefined
  headPending: string | null
  submissions: readonly AgentJournalSubmission[]
  unresolvedRow: { itemId: string; sequence: number } | null
  availNotSignedIn: boolean
  hasLoginCommand: boolean
}

/**
 * Pure monotonic state transition for sign-in refusals (N1 + N2 + C3-F1):
 * - Per-card send baseline & watermark ensure unrelated remote refusals never suppress this card's
 *   return edge, while both arrival orders for the same card reconcile as ONE attempt.
 * - Scope-wide `highestObservedSequence` prevents head shifts or ambiguous unsequenced appearances
 *   from firing false announcements or resetting `unconfirmed`.
 */
export function advanceSignInRefusalTracker(
  prev: SignInRefusalTrackerState | null,
  snap: SignInRefusalTrackerInput
): SignInRefusalTrackerState {
  const sameScope = prev !== null && prev.scopeKey === snap.scopeKey
  const baseWatermarks = sameScope
    ? prev.watermarks
    : new Map<string, ReturnedCardRefusalWatermark>()
  const basePending = sameScope ? prev.prevHeadPending : new Map<string, string | null>()
  const baseBaselines = sameScope ? prev.localSendBaselineSeq : new Map<string, number>()

  let watermarks = baseWatermarks
  let prevHeadPending = basePending
  let localSendBaselineSeq = baseBaselines
  let launchFailureSeq = sameScope ? prev.launchFailureSeq : 0

  const rowSeq = snap.unresolvedRow ? snap.unresolvedRow.sequence : Number.NEGATIVE_INFINITY
  const allSubSeq = highestSignInSubmissionSeq(snap.submissions, snap.hasLoginCommand)
  const priorScopeSeq = sameScope ? prev.highestObservedSequence : Math.max(rowSeq, allSubSeq)
  let highestObservedSequence = priorScopeSeq

  const launchIsSignIn = isSignInLaunchFailure({
    lifecycle: snap.launchLifecycle,
    failureReason: snap.launchFailureReason,
    isOtherFolder: snap.launchIsOtherFolder,
    hasWslHostOffer: snap.launchHasWslHostOffer,
    hasLoginCommand: snap.hasLoginCommand
  })
  const launchNewRefusal =
    sameScope &&
    launchIsSignIn &&
    (snap.launchFailure !== prev.prevLaunchFailure ||
      (prev.prevLaunchStarting && !snap.launchStarting))
  if (launchNewRefusal) {
    launchFailureSeq += 1
  }

  const headCardIsSignIn = isSignInReturnedCard(snap.headCard, snap.hasLoginCommand)
  let queueNewRefusal = false
  let localEdgeJustReconciled = false

  if (snap.headCard) {
    const cardId = snap.headCard.messageId
    const prevPending = basePending.get(cardId) ?? null
    const enteredLocalSend = prevPending !== 'send' && snap.headPending === 'send'
    const justReturnedFromLocalSend = prevPending === 'send' && snap.headPending === null

    if (prevPending !== snap.headPending) {
      prevHeadPending = new Map(basePending).set(cardId, snap.headPending)
    }

    const priorWatermark = baseWatermarks.get(cardId)
    const cardSubSeq = highestSignInSubmissionSeq(snap.submissions, snap.hasLoginCommand, cardId)
    const priorCardSeq = Math.max(
      priorWatermark?.highestSubmittedSequence ?? Number.NEGATIVE_INFINITY,
      cardSubSeq
    )
    const priorBaseline = baseBaselines.get(cardId)
    if (enteredLocalSend) {
      // Per-card baseline: only a journal rejection for THIS card can later mark this send accounted.
      localSendBaselineSeq = new Map(baseBaselines).set(cardId, priorCardSeq)
    } else if (justReturnedFromLocalSend && priorBaseline !== undefined) {
      const nextBaselines = new Map(baseBaselines)
      nextBaselines.delete(cardId)
      localSendBaselineSeq = nextBaselines
    }

    if (headCardIsSignIn) {
      const localSendAlreadyAccounted =
        justReturnedFromLocalSend && priorBaseline !== undefined && priorCardSeq > priorBaseline
      const resolved = resolveReturnedCardRefusal(
        cardId,
        snap.submissions,
        priorWatermark,
        justReturnedFromLocalSend,
        snap.hasLoginCommand,
        localSendAlreadyAccounted,
        enteredLocalSend,
        priorScopeSeq
      )
      const nextWm = resolved.watermark
      if (
        !priorWatermark ||
        priorWatermark.highestSubmittedSequence !== nextWm.highestSubmittedSequence ||
        priorWatermark.attemptCount !== nextWm.attemptCount ||
        priorWatermark.pendingLocalEdge !== nextWm.pendingLocalEdge
      ) {
        watermarks = new Map(baseWatermarks).set(cardId, nextWm)
      }
      if (resolved.reconciledLocalEdge) {
        localEdgeJustReconciled = true
        highestObservedSequence = Math.max(highestObservedSequence, resolved.maxSignInSeq)
      }
      if (
        sameScope &&
        (resolved.isNewRefusal || (!priorWatermark && resolved.maxSignInSeq > priorScopeSeq))
      ) {
        queueNewRefusal = true
      }
      if (resolved.maxSignInSeq > highestObservedSequence) {
        highestObservedSequence = resolved.maxSignInSeq
      }
    }
  }

  const rowNewRefusal =
    sameScope &&
    snap.unresolvedRow !== null &&
    rowSeq > highestObservedSequence &&
    !(localEdgeJustReconciled && rowSeq <= highestObservedSequence)
  highestObservedSequence = Math.max(highestObservedSequence, rowSeq, allSubSeq)

  const hasActiveSignInRefusal = Boolean(
    launchIsSignIn || headCardIsSignIn || snap.unresolvedRow !== null || snap.availNotSignedIn
  )
  const provenNewRefusal =
    sameScope &&
    (launchNewRefusal ||
      queueNewRefusal ||
      rowNewRefusal ||
      (!prev.hasActiveSignInRefusal && snap.availNotSignedIn))
  const refusalSeq = sameScope ? prev.refusalSeq + (provenNewRefusal ? 1 : 0) : 0
  const announcementId = sameScope ? prev.announcementId + (provenNewRefusal ? 1 : 0) : 0

  if (
    sameScope &&
    watermarks === prev.watermarks &&
    prevHeadPending === prev.prevHeadPending &&
    localSendBaselineSeq === prev.localSendBaselineSeq &&
    snap.launchFailure === prev.prevLaunchFailure &&
    snap.launchStarting === prev.prevLaunchStarting &&
    launchFailureSeq === prev.launchFailureSeq &&
    highestObservedSequence === prev.highestObservedSequence &&
    refusalSeq === prev.refusalSeq &&
    announcementId === prev.announcementId &&
    hasActiveSignInRefusal === prev.hasActiveSignInRefusal
  ) {
    return prev
  }

  return {
    scopeKey: snap.scopeKey,
    watermarks,
    prevHeadPending,
    localSendBaselineSeq,
    prevLaunchFailure: snap.launchFailure,
    prevLaunchStarting: snap.launchStarting,
    launchFailureSeq,
    highestObservedSequence,
    refusalSeq,
    announcementId,
    hasActiveSignInRefusal
  }
}
