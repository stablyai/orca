import type { AgentJournalSubmission } from '../../agent-session/journal/agent-session-journal-types'
import { classifyDispatchRejection } from '../../agent-session/requests/structured-agent-session-dispatch-rejection'
import type { QueuedMessageCard } from '../../agent-session/view/structured-agent-session-queued-cards'
import { isNativeChatSignInFailureKind } from './native-chat-sign-in-failure-kind'
import {
  buildKeepCardIdSet,
  deleteFromMap,
  deleteFromSet,
  highestSignInSubmissionSeq,
  isSignInLaunchFailure,
  isSignInReturnedCard,
  pruneMapByActiveIds,
  pruneSetByActiveIds,
  resolveReturnedCardRefusal,
  seedInitialTrackerMaps,
  type ReturnedCardRefusalResolution,
  type ReturnedCardRefusalWatermark
} from './native-chat-sign-in-returned-card'

export {
  isSignInLaunchFailure,
  isSignInReturnedCard,
  resolveReturnedCardRefusal,
  type ReturnedCardRefusalResolution,
  type ReturnedCardRefusalWatermark
}

export type TrackedQueueCardSnapshot = {
  card: QueuedMessageCard
  pending: string | null
}

export type SignInRefusalTrackerState = {
  scopeKey: string
  watermarks: ReadonlyMap<string, ReturnedCardRefusalWatermark>
  prevHeadPending: ReadonlyMap<string, string | null>
  localSendBaselineSeq: ReadonlyMap<string, number>
  localSendAccounted: ReadonlySet<string>
  /** Durable per-scope event IDs (`sub.clientMessageId` and `unresolvedRow.itemId`) already reconciled. */
  countedEventIds: ReadonlySet<string>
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
  trackedCards?: readonly TrackedQueueCardSnapshot[]
  activeCardIds?: readonly string[]
  inFlightPendingIds?: readonly string[]
  submissions: readonly AgentJournalSubmission[]
  unresolvedRow: { itemId: string; sequence: number } | null
  availNotSignedIn: boolean
  hasLoginCommand: boolean
}

/**
 * Unified per-event-ID sign-in refusal tracker (C5 structural fix):
 * reconciles EVERY tracked card (head, non-head, waiting, returned, or handed-off) and every
 * sign-in-classified rejected submission by `clientMessageId` in one loop each render.
 */
export function advanceSignInRefusalTracker(
  prev: SignInRefusalTrackerState | null,
  snap: SignInRefusalTrackerInput
): SignInRefusalTrackerState {
  const sameScope = prev !== null && prev.scopeKey === snap.scopeKey
  const cards: readonly TrackedQueueCardSnapshot[] =
    snap.trackedCards ?? (snap.headCard ? [{ card: snap.headCard, pending: snap.headPending }] : [])

  const rowSeq = snap.unresolvedRow ? snap.unresolvedRow.sequence : Number.NEGATIVE_INFINITY
  const allSubSeq = highestSignInSubmissionSeq(snap.submissions, snap.hasLoginCommand)
  const launchIsSignIn = isSignInLaunchFailure({
    lifecycle: snap.launchLifecycle,
    failureReason: snap.launchFailureReason,
    isOtherFolder: snap.launchIsOtherFolder,
    hasWslHostOffer: snap.launchHasWslHostOffer,
    hasLoginCommand: snap.hasLoginCommand
  })
  const headCardIsSignIn = isSignInReturnedCard(snap.headCard, snap.hasLoginCommand)
  const hasActiveSignInRefusal = Boolean(
    launchIsSignIn || headCardIsSignIn || snap.unresolvedRow !== null || snap.availNotSignedIn
  )

  if (!sameScope) {
    const initial = seedInitialTrackerMaps(
      cards,
      snap.submissions,
      snap.unresolvedRow?.itemId ?? null,
      snap.hasLoginCommand
    )
    return {
      scopeKey: snap.scopeKey,
      ...initial,
      localSendAccounted: new Set<string>(),
      prevLaunchFailure: snap.launchFailure,
      prevLaunchStarting: snap.launchStarting,
      launchFailureSeq: 0,
      highestObservedSequence: Math.max(rowSeq, allSubSeq),
      refusalSeq: 0,
      announcementId: 0,
      hasActiveSignInRefusal
    }
  }

  let watermarks = prev.watermarks
  let prevHeadPending = prev.prevHeadPending
  let localSendBaselineSeq = prev.localSendBaselineSeq
  let localSendAccounted = prev.localSendAccounted
  let countedEventIds = prev.countedEventIds
  let launchFailureSeq = prev.launchFailureSeq
  const priorScopeSeq = prev.highestObservedSequence
  let highestObservedSequence = priorScopeSeq

  const launchNewRefusal =
    launchIsSignIn &&
    (snap.launchFailure !== prev.prevLaunchFailure ||
      (prev.prevLaunchStarting && !snap.launchStarting))
  if (launchNewRefusal) {
    launchFailureSeq += 1
  }

  // Phase A: track pending transitions across ALL visible cards (waiting, returned, head, or non-head).
  const returnedFromLocalSendIds: string[] = []
  const cardById = new Map<string, QueuedMessageCard>()
  for (const { card, pending } of cards) {
    const id = card.messageId
    cardById.set(id, card)
    const prevPending = prevHeadPending.get(id) ?? null
    if (prevPending !== pending) {
      prevHeadPending = new Map(prevHeadPending).set(id, pending)
    }
    if (prevPending !== 'send' && pending === 'send') {
      const wmSeq = watermarks.get(id)?.highestSubmittedSequence ?? Number.NEGATIVE_INFINITY
      const baseline = Math.max(
        wmSeq,
        highestSignInSubmissionSeq(snap.submissions, snap.hasLoginCommand, id)
      )
      localSendBaselineSeq = new Map(localSendBaselineSeq).set(id, baseline)
      localSendAccounted = deleteFromSet(localSendAccounted, id)
      const wm = watermarks.get(id)
      if (wm?.pendingLocalEdge) {
        watermarks = new Map(watermarks).set(id, { ...wm, pendingLocalEdge: false })
      }
    } else if (prevPending === 'send' && pending === null) {
      if (isSignInReturnedCard(card, snap.hasLoginCommand)) {
        returnedFromLocalSendIds.push(id)
      } else {
        localSendBaselineSeq = deleteFromMap(localSendBaselineSeq, id)
        localSendAccounted = deleteFromSet(localSendAccounted, id)
      }
    }
  }

  // Phase B: reconcile EVERY unseen sign-in-classified rejected submission by clientMessageId.
  let submissionNewRefusal = false
  for (const sub of snap.submissions) {
    if (sub.dispatchState !== 'rejected' || countedEventIds.has(sub.clientMessageId)) {
      continue
    }
    const { kind } = classifyDispatchRejection({ reason: sub.reason, rejection: sub.rejection })
    if (!isNativeChatSignInFailureKind(kind, snap.hasLoginCommand)) {
      continue
    }
    countedEventIds = new Set(countedEventIds).add(sub.clientMessageId)

    const candidateIds = [
      sub.queuedMessageId,
      sub.keptAsQueuedMessageId,
      sub.clientMessageId
    ].filter((id): id is string => typeof id === 'string' && id.length > 0)
    const targetCardId =
      candidateIds.find(
        (id) => localSendBaselineSeq.has(id) || watermarks.has(id) || cardById.has(id)
      ) ?? candidateIds[0]
    const subSeq =
      typeof sub.submittedSequence === 'number' ? sub.submittedSequence : Number.NEGATIVE_INFINITY
    const wm = targetCardId ? watermarks.get(targetCardId) : undefined
    const inFlightBaseline = targetCardId ? localSendBaselineSeq.get(targetCardId) : undefined

    if (targetCardId && wm?.pendingLocalEdge) {
      watermarks = new Map(watermarks).set(targetCardId, {
        highestSubmittedSequence: Math.max(wm.highestSubmittedSequence, subSeq),
        attemptCount: wm.attemptCount,
        pendingLocalEdge: false
      })
    } else if (
      targetCardId &&
      inFlightBaseline !== undefined &&
      !localSendAccounted.has(targetCardId) &&
      (subSeq > inFlightBaseline || subSeq === Number.NEGATIVE_INFINITY)
    ) {
      submissionNewRefusal = true
      localSendAccounted = new Set(localSendAccounted).add(targetCardId)
      watermarks = new Map(watermarks).set(targetCardId, {
        highestSubmittedSequence: Math.max(
          wm?.highestSubmittedSequence ?? Number.NEGATIVE_INFINITY,
          subSeq
        ),
        attemptCount: (wm?.attemptCount ?? 0) + 1,
        pendingLocalEdge: false
      })
    } else if (subSeq > priorScopeSeq) {
      submissionNewRefusal = true
      if (targetCardId) {
        watermarks = new Map(watermarks).set(targetCardId, {
          highestSubmittedSequence: Math.max(
            wm?.highestSubmittedSequence ?? Number.NEGATIVE_INFINITY,
            subSeq
          ),
          attemptCount: (wm?.attemptCount ?? 0) + 1,
          pendingLocalEdge: false
        })
      }
    } else if (targetCardId && wm) {
      const nextSeq = Math.max(wm.highestSubmittedSequence, subSeq)
      if (nextSeq !== wm.highestSubmittedSequence) {
        watermarks = new Map(watermarks).set(targetCardId, {
          ...wm,
          highestSubmittedSequence: nextSeq
        })
      }
    }
    if (subSeq > highestObservedSequence) {
      highestObservedSequence = subSeq
    }
  }

  // Phase C: reconcile local 'send' -> null edges (after Phase B so same-render arrivals stay ONE fire).
  let localEdgeNewRefusal = false
  for (const id of returnedFromLocalSendIds) {
    if (localSendAccounted.has(id)) {
      localSendAccounted = deleteFromSet(localSendAccounted, id)
    } else {
      localEdgeNewRefusal = true
      const wm = watermarks.get(id)
      watermarks = new Map(watermarks).set(id, {
        highestSubmittedSequence: wm?.highestSubmittedSequence ?? Number.NEGATIVE_INFINITY,
        attemptCount: (wm?.attemptCount ?? 0) + 1,
        pendingLocalEdge: true
      })
    }
    localSendBaselineSeq = deleteFromMap(localSendBaselineSeq, id)
  }

  // Phase D: standalone status-row refusals (submission-backed rows already live in countedEventIds).
  let rowNewRefusal = false
  if (snap.unresolvedRow && !countedEventIds.has(snap.unresolvedRow.itemId)) {
    countedEventIds = new Set(countedEventIds).add(snap.unresolvedRow.itemId)
    if (rowSeq > highestObservedSequence) {
      rowNewRefusal = true
    }
  }
  highestObservedSequence = Math.max(highestObservedSequence, rowSeq, allSubSeq)

  if (snap.activeCardIds !== undefined) {
    const keepSet = buildKeepCardIdSet({
      activeCardIds: snap.activeCardIds,
      inFlightPendingIds: snap.inFlightPendingIds,
      localSendBaselineSeq,
      submissions: snap.submissions
    })
    watermarks = pruneMapByActiveIds(watermarks, keepSet)
    prevHeadPending = pruneMapByActiveIds(prevHeadPending, keepSet)
    localSendBaselineSeq = pruneMapByActiveIds(localSendBaselineSeq, keepSet)
    localSendAccounted = pruneSetByActiveIds(localSendAccounted, keepSet)
  }

  const provenNewRefusal =
    launchNewRefusal ||
    submissionNewRefusal ||
    localEdgeNewRefusal ||
    rowNewRefusal ||
    (!prev.hasActiveSignInRefusal && snap.availNotSignedIn)
  const refusalSeq = prev.refusalSeq + (provenNewRefusal ? 1 : 0)
  const announcementId = prev.announcementId + (provenNewRefusal ? 1 : 0)

  if (
    watermarks === prev.watermarks &&
    prevHeadPending === prev.prevHeadPending &&
    localSendBaselineSeq === prev.localSendBaselineSeq &&
    localSendAccounted === prev.localSendAccounted &&
    countedEventIds === prev.countedEventIds &&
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
    localSendAccounted,
    countedEventIds,
    prevLaunchFailure: snap.launchFailure,
    prevLaunchStarting: snap.launchStarting,
    launchFailureSeq,
    highestObservedSequence,
    refusalSeq,
    announcementId,
    hasActiveSignInRefusal
  }
}
