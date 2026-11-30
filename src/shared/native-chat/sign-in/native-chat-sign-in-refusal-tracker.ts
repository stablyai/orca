import type { AgentJournalSubmission } from '../../agent-session/journal/agent-session-journal-types'
import type { QueuedMessageCard } from '../../agent-session/view/structured-agent-session-queued-cards'
import {
  highestSignInSubmissionSeq,
  isSignInLaunchFailure,
  isSignInReturnedCard,
  resolveReturnedCardRefusal,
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

function pruneMapByActiveIds<T>(
  map: ReadonlyMap<string, T>,
  activeSet: ReadonlySet<string>
): ReadonlyMap<string, T> {
  for (const key of map.keys()) {
    if (!activeSet.has(key)) {
      const next = new Map<string, T>()
      for (const [k, v] of map) {
        if (activeSet.has(k)) {
          next.set(k, v)
        }
      }
      return next
    }
  }
  return map
}

function pruneSetByActiveIds(
  set: ReadonlySet<string>,
  activeSet: ReadonlySet<string>
): ReadonlySet<string> {
  for (const key of set) {
    if (!activeSet.has(key)) {
      const next = new Set<string>()
      for (const k of set) {
        if (activeSet.has(k)) {
          next.add(k)
        }
      }
      return next
    }
  }
  return set
}

export type SignInRefusalTrackerState = {
  scopeKey: string
  watermarks: ReadonlyMap<string, ReturnedCardRefusalWatermark>
  prevHeadPending: ReadonlyMap<string, string | null>
  localSendBaselineSeq: ReadonlyMap<string, number>
  /** Cards whose currently in-flight `'send'` already fired a refusal on a prior render (C4-F1). */
  localSendAccounted: ReadonlySet<string>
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
  /** Active queue card IDs used to prune per-card maps without dropping `highestObservedSequence`. */
  activeCardIds?: readonly string[]
  submissions: readonly AgentJournalSubmission[]
  unresolvedRow: { itemId: string; sequence: number } | null
  availNotSignedIn: boolean
  hasLoginCommand: boolean
}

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
  const baseAccounted = sameScope ? prev.localSendAccounted : new Set<string>()

  let watermarks = baseWatermarks
  let prevHeadPending = basePending
  let localSendBaselineSeq = baseBaselines
  let localSendAccounted = baseAccounted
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
    const priorBaseline = baseBaselines.get(cardId)
    const alreadyAccountedOnPriorRender = !enteredLocalSend && baseAccounted.has(cardId)
    let activeBaseline: number | undefined = priorBaseline

    if (enteredLocalSend) {
      const baseline = Math.max(
        priorWatermark?.highestSubmittedSequence ?? Number.NEGATIVE_INFINITY,
        highestSignInSubmissionSeq(snap.submissions, snap.hasLoginCommand, cardId)
      )
      localSendBaselineSeq = new Map(baseBaselines).set(cardId, baseline)
      activeBaseline = baseline
      if (baseAccounted.has(cardId)) {
        const nextAcc = new Set(baseAccounted)
        nextAcc.delete(cardId)
        localSendAccounted = nextAcc
      }
    } else if (justReturnedFromLocalSend) {
      if (priorBaseline !== undefined) {
        const nextBaselines = new Map(baseBaselines)
        nextBaselines.delete(cardId)
        localSendBaselineSeq = nextBaselines
      }
      if (baseAccounted.has(cardId)) {
        const nextAcc = new Set(baseAccounted)
        nextAcc.delete(cardId)
        localSendAccounted = nextAcc
      }
    }

    if (headCardIsSignIn) {
      const inFlightBaseline =
        snap.headPending === 'send' || justReturnedFromLocalSend ? activeBaseline : undefined
      const resolved = resolveReturnedCardRefusal(
        cardId,
        snap.submissions,
        priorWatermark,
        justReturnedFromLocalSend,
        snap.hasLoginCommand,
        alreadyAccountedOnPriorRender,
        enteredLocalSend,
        priorScopeSeq,
        inFlightBaseline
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
      if (resolved.countedInFlightSend && snap.headPending === 'send') {
        localSendAccounted = new Set(localSendAccounted).add(cardId)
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

  if (snap.activeCardIds !== undefined) {
    const activeSet = new Set(snap.activeCardIds)
    watermarks = pruneMapByActiveIds(watermarks, activeSet)
    prevHeadPending = pruneMapByActiveIds(prevHeadPending, activeSet)
    localSendBaselineSeq = pruneMapByActiveIds(localSendBaselineSeq, activeSet)
    localSendAccounted = pruneSetByActiveIds(localSendAccounted, activeSet)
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
    localSendAccounted === prev.localSendAccounted &&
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
    prevLaunchFailure: snap.launchFailure,
    prevLaunchStarting: snap.launchStarting,
    launchFailureSeq,
    highestObservedSequence,
    refusalSeq,
    announcementId,
    hasActiveSignInRefusal
  }
}
