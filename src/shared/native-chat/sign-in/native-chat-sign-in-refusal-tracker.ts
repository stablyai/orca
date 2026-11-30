import type { AgentJournalSubmission } from '../../agent-session/journal/agent-session-journal-types'
import { classifyDispatchRejection } from '../../agent-session/requests/structured-agent-session-dispatch-rejection'
import type { QueuedMessageCard } from '../../agent-session/view/structured-agent-session-queued-cards'
import { isNativeChatSignInFailureKind } from './native-chat-sign-in-state'

export type ReturnedCardRefusalWatermark = {
  /** Authoritative highest observed `submittedSequence` for sign-in rejections of this card. */
  highestSubmittedSequence: number
  /** Monotonic count of proven refusal attempts for this card. */
  attemptCount: number
  /** True after a local `pending 'send' -> null` edge until its matching rejected submission lands. */
  pendingLocalEdge: boolean
}

export type ReturnedCardRefusalResolution = {
  token: string
  watermark: ReturnedCardRefusalWatermark
  /** True only when an unambiguously newer refusal attempt occurred compared to `prev`. */
  isNewRefusal: boolean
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
  const classified = classifyDispatchRejection({
    reason: card.returnedReason ?? null,
    rejection: card.returnedRejection
  })
  return isNativeChatSignInFailureKind(classified.kind, hasLoginCommand)
}

/**
 * Pairs a sign-in-classified returned card against sign-in-classified rejected submissions via
 * `queuedMessageId`, `keptAsQueuedMessageId`, or `clientMessageId`.
 * - Reconciles a local `pending 'send' -> null` edge with its subsequently arriving rejected
 *   submission as ONE attempt (never double-counting).
 * - Treats submissions without a strictly higher authoritative `submittedSequence` (e.g. tied or
 *   regressed timestamps, or lexical `clientMessageId` differences) as ambiguous: keeps current
 *   attempt count and returns `isNewRefusal: false` so `unconfirmed` is never reset and no bogus
 *   announcement fires.
 */
export function resolveReturnedCardRefusal(
  messageId: string,
  submissions: readonly AgentJournalSubmission[],
  prev: ReturnedCardRefusalWatermark | undefined,
  localSendJustReturned: boolean,
  hasLoginCommand = false
): ReturnedCardRefusalResolution {
  let maxSignInSeq = Number.NEGATIVE_INFINITY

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
    const classified = classifyDispatchRejection({
      reason: sub.reason,
      rejection: sub.rejection
    })
    if (!isNativeChatSignInFailureKind(classified.kind, hasLoginCommand)) {
      continue
    }
    if (typeof sub.submittedSequence === 'number' && sub.submittedSequence > maxSignInSeq) {
      maxSignInSeq = sub.submittedSequence
    }
  }

  if (prev === undefined) {
    const initialWatermark: ReturnedCardRefusalWatermark = {
      highestSubmittedSequence: maxSignInSeq,
      attemptCount: localSendJustReturned ? 1 : 0,
      pendingLocalEdge: localSendJustReturned
    }
    return {
      token: `queue:${messageId}:attempt:${initialWatermark.attemptCount}`,
      watermark: initialWatermark,
      isNewRefusal: false
    }
  }

  let highestSubmittedSequence = prev.highestSubmittedSequence
  let attemptCount = prev.attemptCount
  let pendingLocalEdge = prev.pendingLocalEdge
  let isNewRefusal = false

  if (localSendJustReturned) {
    attemptCount += 1
    pendingLocalEdge = true
    isNewRefusal = true
  }

  if (maxSignInSeq > highestSubmittedSequence) {
    highestSubmittedSequence = maxSignInSeq
    if (pendingLocalEdge) {
      // Reconcile the arriving rejected submission with the local send edge as ONE attempt.
      pendingLocalEdge = false
    } else {
      attemptCount += 1
      isNewRefusal = true
    }
  }

  const watermark: ReturnedCardRefusalWatermark = {
    highestSubmittedSequence,
    attemptCount,
    pendingLocalEdge
  }

  return {
    token: `queue:${messageId}:attempt:${attemptCount}`,
    watermark,
    isNewRefusal
  }
}

export type SignInRefusalTrackerState = {
  scopeKey: string
  watermarks: ReadonlyMap<string, ReturnedCardRefusalWatermark>
  prevHeadPending: ReadonlyMap<string, string | null>
  prevLaunchFailure: unknown
  prevLaunchStarting: boolean
  launchFailureSeq: number
  highestRowSequence: number
  prevSignInQueueCardId: string | null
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
 * Pure monotonic state transition for sign-in refusals:
 * - Only sign-in-classified sources contribute to `hasActiveSignInRefusal`.
 * - Non-sign-in failures (usage limits, network errors, cancellations, otherFolder, wslHostOffer,
 *   cliMissing) never spawn the sign-in card or preempt the usage-limit card.
 * - `refusalSeq` and `announcementId` advance ONLY on a proven new sign-in refusal after initial
 *   mount (never on remount, ambiguous queue changes, or duplicate source churn).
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
  let watermarks = baseWatermarks
  let prevHeadPending = basePending
  let launchFailureSeq = sameScope ? prev.launchFailureSeq : 0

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
  const signInQueueCardId = headCardIsSignIn && snap.headCard ? snap.headCard.messageId : null
  let queueNewRefusal = false

  if (snap.headCard) {
    const cardId = snap.headCard.messageId
    const prevPending = basePending.get(cardId) ?? null
    if (prevPending !== snap.headPending) {
      const nextPending = new Map(basePending)
      nextPending.set(cardId, snap.headPending)
      prevHeadPending = nextPending
    }
    if (headCardIsSignIn) {
      const justReturnedFromLocalSend = prevPending === 'send' && snap.headPending === null
      const priorWatermark = baseWatermarks.get(cardId)
      const resolved = resolveReturnedCardRefusal(
        cardId,
        snap.submissions,
        priorWatermark,
        justReturnedFromLocalSend,
        snap.hasLoginCommand
      )
      if (
        !priorWatermark ||
        priorWatermark.highestSubmittedSequence !== resolved.watermark.highestSubmittedSequence ||
        priorWatermark.attemptCount !== resolved.watermark.attemptCount ||
        priorWatermark.pendingLocalEdge !== resolved.watermark.pendingLocalEdge
      ) {
        const nextWatermarks = new Map(baseWatermarks)
        nextWatermarks.set(cardId, resolved.watermark)
        watermarks = nextWatermarks
      }
      if (sameScope && (resolved.isNewRefusal || prev.prevSignInQueueCardId !== cardId)) {
        queueNewRefusal = true
      }
    }
  }

  const rowSeq = snap.unresolvedRow ? snap.unresolvedRow.sequence : Number.NEGATIVE_INFINITY
  const prevRowSeq = sameScope ? prev.highestRowSequence : rowSeq
  const highestRowSequence = Math.max(prevRowSeq, rowSeq)
  const rowNewRefusal = sameScope && snap.unresolvedRow !== null && rowSeq > prevRowSeq

  const hasActiveSignInRefusal = Boolean(
    launchIsSignIn || headCardIsSignIn || snap.unresolvedRow !== null || snap.availNotSignedIn
  )
  const availNewRefusal =
    sameScope &&
    !prev.hasActiveSignInRefusal &&
    snap.availNotSignedIn &&
    !launchNewRefusal &&
    !queueNewRefusal &&
    !rowNewRefusal

  const provenNewRefusal =
    sameScope && (launchNewRefusal || queueNewRefusal || rowNewRefusal || availNewRefusal)
  const refusalSeq = sameScope ? prev.refusalSeq + (provenNewRefusal ? 1 : 0) : 0
  const announcementId = sameScope ? prev.announcementId + (provenNewRefusal ? 1 : 0) : 0

  if (
    sameScope &&
    watermarks === prev.watermarks &&
    prevHeadPending === prev.prevHeadPending &&
    snap.launchFailure === prev.prevLaunchFailure &&
    snap.launchStarting === prev.prevLaunchStarting &&
    launchFailureSeq === prev.launchFailureSeq &&
    highestRowSequence === prev.highestRowSequence &&
    signInQueueCardId === prev.prevSignInQueueCardId &&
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
    prevLaunchFailure: snap.launchFailure,
    prevLaunchStarting: snap.launchStarting,
    launchFailureSeq,
    highestRowSequence,
    prevSignInQueueCardId: signInQueueCardId,
    refusalSeq,
    announcementId,
    hasActiveSignInRefusal
  }
}
