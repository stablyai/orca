import { describe, expect, it } from 'vitest'
import { agentSessionFailureWords } from '../../agent-session/failures/agent-session-failure-words'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../agent-session/journal/agent-session-journal-types'
import type { QueuedMessageCard } from '../../agent-session/view/structured-agent-session-queued-cards'
import {
  advanceSignInRefusalTracker,
  resolveLatestUnresolvedSignInFailureRow,
  resolveReturnedCardRefusal,
  selectSignInSendTarget,
  type SignInRefusalTrackerInput
} from './native-chat-sign-in-state'

function rejectedSub(
  overrides: Partial<AgentJournalSubmission> & { clientMessageId: string }
): AgentJournalSubmission {
  return {
    fence: 1,
    payloadFingerprint: 'fp',
    dispatchState: 'rejected',
    providerItemId: null,
    reason: null,
    resolvedAt: null,
    submittedAt: 1_000,
    rejection: { kind: 'notSignedIn' },
    ...overrides
  }
}

function returnedCard(overrides: Partial<QueuedMessageCard> = {}): QueuedMessageCard {
  return {
    messageId: 'q1',
    position: 0,
    text: 'fix tests',
    state: 'returned',
    hold: 'returned',
    returnedReason: "Codex isn't signed in.",
    returnedRejection: { kind: 'notSignedIn' },
    ...overrides
  }
}

function baseTrackerSnap(
  overrides: Partial<SignInRefusalTrackerInput> = {}
): SignInRefusalTrackerInput {
  return {
    scopeKey: 'chat-1',
    launchLifecycle: null,
    launchFailure: null,
    launchFailureReason: undefined,
    launchIsOtherFolder: false,
    launchHasWslHostOffer: false,
    launchStarting: false,
    headCard: undefined,
    headPending: null,
    submissions: [],
    unresolvedRow: null,
    availNotSignedIn: false,
    hasLoginCommand: true,
    ...overrides
  }
}

describe('sign-in refusal identity and Send target invariants', () => {
  it('reconciles local send->null edge + arriving submission as ONE attempt and refuses to announce or reset on ambiguous chronology or pruning', () => {
    const firstSub = rejectedSub({
      clientMessageId: 'c1',
      queuedMessageId: 'q1',
      submittedSequence: 5,
      submittedAt: 1_000,
      resolvedAt: 1_010
    })

    // Initial observation latches watermark without reporting a new refusal.
    const init = resolveReturnedCardRefusal('q1', [firstSub], undefined, false)
    expect(init.isNewRefusal).toBe(false)
    expect(init.watermark.highestSubmittedSequence).toBe(5)
    expect(init.watermark.attemptCount).toBe(0)

    // Pruning the submission list never regresses the watermark or resets attemptCount.
    const pruned = resolveReturnedCardRefusal('q1', [], init.watermark, false)
    expect(pruned.isNewRefusal).toBe(false)
    expect(pruned.watermark).toEqual(init.watermark)
    expect(pruned.token).toBe(init.token)

    // Ambiguous submission (different lexical clientMessageId, tied/missing sequence, same/earlier timestamps)
    // does NOT advance attemptCount or announce a refusal.
    const ambiguousSub = rejectedSub({
      clientMessageId: 'z9',
      keptAsQueuedMessageId: 'q1',
      submittedSequence: 5,
      submittedAt: 900,
      resolvedAt: 950
    })
    const ambiguous = resolveReturnedCardRefusal('q1', [ambiguousSub], pruned.watermark, false)
    expect(ambiguous.isNewRefusal).toBe(false)
    expect(ambiguous.token).toBe(init.token)

    // Local pending(q1) 'send' -> null edge counts as ONE new refusal attempt.
    const localEdge = resolveReturnedCardRefusal('q1', [firstSub], ambiguous.watermark, true)
    expect(localEdge.isNewRefusal).toBe(true)
    expect(localEdge.watermark.attemptCount).toBe(1)
    expect(localEdge.watermark.pendingLocalEdge).toBe(true)

    // When that same retry's rejected submission arrives with sequence 8, it reconciles into the SAME attempt (no double count!).
    const secondSub = rejectedSub({
      clientMessageId: 'c2',
      keptAsQueuedMessageId: 'q1',
      submittedSequence: 8,
      submittedAt: 2_000,
      resolvedAt: 2_010
    })
    const reconciled = resolveReturnedCardRefusal(
      'q1',
      [firstSub, secondSub],
      localEdge.watermark,
      false
    )
    expect(reconciled.isNewRefusal).toBe(false)
    expect(reconciled.watermark.attemptCount).toBe(1)
    expect(reconciled.watermark.pendingLocalEdge).toBe(false)
    expect(reconciled.watermark.highestSubmittedSequence).toBe(8)
    expect(reconciled.token).toBe(localEdge.token)

    // A later remote retry with strictly higher sequence (without a local edge) DOES count as a new refusal.
    const thirdSub = rejectedSub({
      clientMessageId: 'c3',
      queuedMessageId: 'q1',
      submittedSequence: 12,
      submittedAt: 3_000
    })
    const remoteRetry = resolveReturnedCardRefusal('q1', [thirdSub], reconciled.watermark, false)
    expect(remoteRetry.isNewRefusal).toBe(true)
    expect(remoteRetry.watermark.attemptCount).toBe(2)
  })

  it('never treats usage-limit returned cards, non-sign-in rejections, or non-sign-in launch failures as sign-in refusals', () => {
    const usageLimitCard = returnedCard({
      messageId: 'q-usage',
      returnedReason: 'Codex hit its usage limit.',
      returnedRejection: { kind: 'usageLimitReached' }
    })
    const untypedCard = returnedCard({
      messageId: 'q-untyped',
      returnedReason: 'Some unknown transport error',
      returnedRejection: undefined
    })

    const t0 = advanceSignInRefusalTracker(
      null,
      baseTrackerSnap({
        headCard: usageLimitCard,
        submissions: [
          rejectedSub({
            clientMessageId: 'c-usage',
            queuedMessageId: 'q-usage',
            submittedSequence: 2,
            rejection: { kind: 'usageLimitReached' }
          })
        ]
      })
    )
    expect(t0.hasActiveSignInRefusal).toBe(false)
    expect(t0.announcementId).toBe(0)

    const t1 = advanceSignInRefusalTracker(
      t0,
      baseTrackerSnap({
        headCard: untypedCard,
        launchLifecycle: 'failed',
        launchFailure: { code: 'agent_session_start_failed', details: { reason: 'cliMissing' } },
        launchFailureReason: 'cliMissing'
      })
    )
    expect(t1.hasActiveSignInRefusal).toBe(false)
    expect(t1.announcementId).toBe(0)

    // otherFolder / wslHostOffer launch failures are also excluded.
    const t2 = advanceSignInRefusalTracker(
      t1,
      baseTrackerSnap({
        launchLifecycle: 'failed',
        launchFailure: { code: 'agent_session_identity_required', details: { otherFolder: true } },
        launchFailureReason: 'notSignedIn',
        launchIsOtherFolder: true
      })
    )
    expect(t2.hasActiveSignInRefusal).toBe(false)
    expect(t2.announcementId).toBe(0)

    // Genuine sign-in returned card triggers once on first provenance; head shifts without a strictly newer refusal NEVER announce or reset (N1).
    const signInCard1 = returnedCard({ messageId: 'q-auth-1' })
    const sub1 = rejectedSub({
      clientMessageId: 'c-auth-1',
      queuedMessageId: 'q-auth-1',
      submittedSequence: 5
    })
    const t3 = advanceSignInRefusalTracker(
      t2,
      baseTrackerSnap({
        headCard: signInCard1,
        submissions: [sub1],
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], [sub1], true)
      })
    )
    expect(t3.hasActiveSignInRefusal).toBe(true)
    expect(t3.announcementId).toBe(1)
    expect(t3.refusalSeq).toBe(1)

    // Deleting q-auth-1 so an older returned card q-auth-0 (seq 3 <= 5) becomes head does NOT announce or reset (N1).
    const olderCard = returnedCard({ messageId: 'q-auth-0' })
    const olderSub = rejectedSub({
      clientMessageId: 'c-auth-0',
      queuedMessageId: 'q-auth-0',
      submittedSequence: 3
    })
    const t3AfterDelete = advanceSignInRefusalTracker(
      t3,
      baseTrackerSnap({
        headCard: olderCard,
        submissions: [olderSub],
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], [olderSub], true)
      })
    )
    expect(t3AfterDelete.announcementId).toBe(1)
    expect(t3AfterDelete.refusalSeq).toBe(1)

    // A non-sign-in card shifting in front of q-auth-1 and then leaving does NOT announce or reset (N1).
    const t3Shifted = advanceSignInRefusalTracker(
      t3AfterDelete,
      baseTrackerSnap({ headCard: usageLimitCard, submissions: [sub1] })
    )
    const t3Back = advanceSignInRefusalTracker(
      t3Shifted,
      baseTrackerSnap({
        headCard: signInCard1,
        submissions: [sub1],
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], [sub1], true)
      })
    )
    expect(t3Back.announcementId).toBe(1)
    expect(t3Back.refusalSeq).toBe(1)

    // Order A (N2): local pending 'send' -> null edge first, then rejected submission (seq 10) + real unresolvedRow (seq 10) -> ONE attempt total!
    const t4 = advanceSignInRefusalTracker(
      t3Back,
      baseTrackerSnap({
        headCard: signInCard1,
        headPending: 'send',
        submissions: [sub1],
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], [sub1], true)
      })
    )
    const t5 = advanceSignInRefusalTracker(
      t4,
      baseTrackerSnap({
        headCard: signInCard1,
        headPending: null,
        submissions: [sub1],
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], [sub1], true)
      })
    )
    expect(t5.announcementId).toBe(2)
    expect(t5.refusalSeq).toBe(2)

    const sub2 = rejectedSub({
      clientMessageId: 'c-auth-2',
      queuedMessageId: 'q-auth-1',
      submittedSequence: 10
    })
    const t6 = advanceSignInRefusalTracker(
      t5,
      baseTrackerSnap({
        headCard: signInCard1,
        headPending: null,
        submissions: [sub1, sub2],
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], [sub1, sub2], true)
      })
    )
    expect(t6.announcementId).toBe(2)
    expect(t6.refusalSeq).toBe(2)

    // Order B (N2): journal rejection (seq 14) + real unresolvedRow arrive BEFORE pending 'send' -> null edge -> ONE attempt total, no stale pendingLocalEdge!
    const t7 = advanceSignInRefusalTracker(
      t6,
      baseTrackerSnap({
        headCard: signInCard1,
        headPending: 'send',
        submissions: [sub1, sub2],
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], [sub1, sub2], true)
      })
    )
    const sub3 = rejectedSub({
      clientMessageId: 'c-auth-3',
      queuedMessageId: 'q-auth-1',
      submittedSequence: 14
    })
    const t8 = advanceSignInRefusalTracker(
      t7,
      baseTrackerSnap({
        headCard: signInCard1,
        headPending: 'send',
        submissions: [sub1, sub2, sub3],
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], [sub1, sub2, sub3], true)
      })
    )
    expect(t8.announcementId).toBe(3)
    expect(t8.refusalSeq).toBe(3)

    const t9 = advanceSignInRefusalTracker(
      t8,
      baseTrackerSnap({
        headCard: signInCard1,
        headPending: null,
        submissions: [sub1, sub2, sub3],
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], [sub1, sub2, sub3], true)
      })
    )
    expect(t9.announcementId).toBe(3)
    expect(t9.refusalSeq).toBe(3)
    expect(t9.watermarks.get('q-auth-1')?.pendingLocalEdge).toBe(false)

    // A later remote attempt (seq 18) is NOT absorbed by any stale local edge and fires ONCE.
    const sub4 = rejectedSub({
      clientMessageId: 'c-auth-remote-4',
      queuedMessageId: 'q-auth-1',
      submittedSequence: 18
    })
    const t10 = advanceSignInRefusalTracker(
      t9,
      baseTrackerSnap({
        headCard: signInCard1,
        headPending: null,
        submissions: [sub1, sub2, sub3, sub4],
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], [sub1, sub2, sub3, sub4], true)
      })
    )
    expect(t10.announcementId).toBe(4)
    expect(t10.refusalSeq).toBe(4)

    // C3-F1(a): interleaved unrelated remote sign-in failure (card B / status seq 22) while card A
    // is sending MUST NOT suppress card A's return edge when card A returns without its own sequence yet.
    const t11 = advanceSignInRefusalTracker(
      t10,
      baseTrackerSnap({
        headCard: signInCard1,
        headPending: 'send',
        submissions: [sub1, sub2, sub3, sub4],
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], [sub1, sub2, sub3, sub4], true)
      })
    )
    const unrelatedSubB = rejectedSub({
      clientMessageId: 'c-other-card-b',
      queuedMessageId: 'q-other-b',
      submittedSequence: 22
    })
    const t12 = advanceSignInRefusalTracker(
      t11,
      baseTrackerSnap({
        headCard: signInCard1,
        headPending: 'send',
        submissions: [sub1, sub2, sub3, sub4, unrelatedSubB],
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow(
          [],
          [sub1, sub2, sub3, sub4, unrelatedSubB],
          true
        )
      })
    )
    expect(t12.announcementId).toBe(5)
    expect(t12.refusalSeq).toBe(5)

    // Card A returns (missing sequence / submission not yet landed) -> MUST STILL fire ONCE!
    const t13 = advanceSignInRefusalTracker(
      t12,
      baseTrackerSnap({
        headCard: signInCard1,
        headPending: null,
        submissions: [sub1, sub2, sub3, sub4, unrelatedSubB],
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow(
          [],
          [sub1, sub2, sub3, sub4, unrelatedSubB],
          true
        )
      })
    )
    expect(t13.announcementId).toBe(6)
    expect(t13.refusalSeq).toBe(6)

    // Card A's own submission arrives later at seq 25 -> reconciles pendingLocalEdge cleanly (0 extra fire).
    const sub5 = rejectedSub({
      clientMessageId: 'c-auth-5',
      queuedMessageId: 'q-auth-1',
      submittedSequence: 25
    })
    const t14 = advanceSignInRefusalTracker(
      t13,
      baseTrackerSnap({
        headCard: signInCard1,
        headPending: null,
        submissions: [sub1, sub2, sub3, sub4, unrelatedSubB, sub5],
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow(
          [],
          [sub1, sub2, sub3, sub4, unrelatedSubB, sub5],
          true
        )
      })
    )
    expect(t14.announcementId).toBe(6)
    expect(t14.refusalSeq).toBe(6)
    expect(t14.watermarks.get('q-auth-1')?.pendingLocalEdge).toBe(false)

    // C3-F1(b) local-first: prev === undefined card q-fresh steered in a scope with priorScopeSeq = 25.
    const freshLocalFirst = resolveReturnedCardRefusal(
      'q-fresh-1',
      [sub5],
      undefined,
      true,
      true,
      false,
      false,
      25
    )
    expect(freshLocalFirst.isNewRefusal).toBe(true)
    expect(freshLocalFirst.watermark.pendingLocalEdge).toBe(true)
    expect(freshLocalFirst.reconciledLocalEdge).toBe(false)
    const freshSub1 = rejectedSub({
      clientMessageId: 'c-fresh-1',
      queuedMessageId: 'q-fresh-1',
      submittedSequence: 30
    })
    const freshLocalReconciled = resolveReturnedCardRefusal(
      'q-fresh-1',
      [sub5, freshSub1],
      freshLocalFirst.watermark,
      false,
      true,
      false,
      false,
      25
    )
    expect(freshLocalReconciled.isNewRefusal).toBe(false)
    expect(freshLocalReconciled.reconciledLocalEdge).toBe(true)
    expect(freshLocalReconciled.watermark.pendingLocalEdge).toBe(false)

    // C3-F1(b) same-render arrival: prev === undefined card q-fresh-2 arrives with local edge + seq 32 in same render ->
    // fires ONCE, clears pendingLocalEdge immediately so a subsequent remote retry (seq 35) is NEVER swallowed!
    const freshSub2 = rejectedSub({
      clientMessageId: 'c-fresh-2',
      queuedMessageId: 'q-fresh-2',
      submittedSequence: 32
    })
    const freshSameRender = resolveReturnedCardRefusal(
      'q-fresh-2',
      [sub5, freshSub2],
      undefined,
      true,
      true,
      false,
      false,
      25
    )
    expect(freshSameRender.isNewRefusal).toBe(true)
    expect(freshSameRender.reconciledLocalEdge).toBe(true)
    expect(freshSameRender.watermark.pendingLocalEdge).toBe(false)

    const freshRemoteRetry = rejectedSub({
      clientMessageId: 'c-fresh-2-remote',
      queuedMessageId: 'q-fresh-2',
      submittedSequence: 35
    })
    const afterRemote = resolveReturnedCardRefusal(
      'q-fresh-2',
      [sub5, freshSub2, freshRemoteRetry],
      freshSameRender.watermark,
      false,
      true,
      false,
      false,
      32
    )
    expect(afterRemote.isNewRefusal).toBe(true)
    expect(afterRemote.watermark.attemptCount).toBe(2)

    // Ambiguous unsequenced first appearance (no submission, no local edge) stays active without announcing (N1).
    const unseqInit = advanceSignInRefusalTracker(null, baseTrackerSnap())
    const unseqCard = advanceSignInRefusalTracker(
      unseqInit,
      baseTrackerSnap({ headCard: returnedCard({ messageId: 'q-unseq' }) })
    )
    expect(unseqCard.hasActiveSignInRefusal).toBe(true)
    expect(unseqCard.announcementId).toBe(0)
    expect(unseqCard.refusalSeq).toBe(0)
  })

  it('finds only unresolved sign-in failure rows after the latest successful non-command turn', () => {
    const items: AgentJournalRenderItem[] = [
      {
        itemId: 'old-status',
        revision: 1,
        sequence: 1,
        observedAt: 100,
        body: {
          kind: 'status',
          tone: 'error',
          ...agentSessionFailureWords(
            { kind: 'notSignedIn' },
            { agentName: 'Codex', surface: 'row' }
          )
        }
      },
      {
        itemId: 'turn-ok',
        revision: 1,
        sequence: 2,
        observedAt: 200,
        body: {
          kind: 'turn',
          turnId: 't1',
          state: 'completed',
          outcome: 'success',
          completedAt: 250
        }
      },
      {
        itemId: 'cli-missing',
        revision: 1,
        sequence: 3,
        observedAt: 300,
        body: {
          kind: 'status',
          tone: 'error',
          ...agentSessionFailureWords(
            { kind: 'cliMissing' },
            { agentName: 'Codex', surface: 'row' }
          )
        }
      }
    ]
    expect(resolveLatestUnresolvedSignInFailureRow(items, [], false)).toBeNull()

    const withNewSignIn: AgentJournalRenderItem[] = [
      ...items,
      {
        itemId: 'new-status',
        revision: 1,
        sequence: 4,
        observedAt: 400,
        body: {
          kind: 'status',
          tone: 'error',
          ...agentSessionFailureWords(
            { kind: 'notSignedIn' },
            { agentName: 'Codex', surface: 'row' }
          )
        }
      }
    ]
    expect(resolveLatestUnresolvedSignInFailureRow(withNewSignIn, [], false)).toEqual({
      itemId: 'new-status',
      sequence: 4,
      fact: { kind: 'notSignedIn' },
      kind: 'notSignedIn'
    })
  })

  it('enforces launch precedence, global FIFO (mailLeads + cards[0]), combined sendBlockedReason, stopping/starting disabled reasons, and omits unknown legacy prose', () => {
    const baseLaunch: Parameters<typeof selectSignInSendTarget>[0]['launch'] = {
      lifecycle: null,
      failureReason: undefined,
      isOtherFolder: false,
      hasWslHostOffer: false,
      starting: false,
      hasFirstMessage: false
    }
    const baseQueue: Parameters<typeof selectSignInSendTarget>[0]['queue'] = {
      cards: [returnedCard()],
      mailLeads: false,
      queueCapable: true,
      editingMessageId: undefined,
      pendingForHead: null,
      queuePending: null,
      stopping: false
    }

    // Launch failure takes precedence over returned queue card and reflects sendBlockedReason.
    expect(
      selectSignInSendTarget({
        launch: {
          ...baseLaunch,
          lifecycle: 'failed',
          failureReason: 'notSignedIn',
          hasFirstMessage: true
        },
        queue: baseQueue,
        hasLoginCommand: false,
        sendBlockedReason: 'Host offline',
        stopping: false
      })
    ).toEqual({
      kind: 'retryLaunch',
      hasFirstMessage: true,
      disabled: true,
      disabledReason: { kind: 'blocked', text: 'Host offline' }
    })

    // Stopping/starting provides a typed translatable disabledReason even when sendBlockedReason is null.
    expect(
      selectSignInSendTarget({
        launch: {
          ...baseLaunch,
          lifecycle: 'failed',
          failureReason: 'notSignedIn',
          starting: true
        },
        queue: baseQueue,
        hasLoginCommand: false,
        sendBlockedReason: null,
        stopping: false
      })
    ).toEqual({
      kind: 'retryLaunch',
      hasFirstMessage: false,
      disabled: true,
      disabledReason: { kind: 'starting' }
    })

    expect(
      selectSignInSendTarget({
        launch: baseLaunch,
        queue: baseQueue,
        hasLoginCommand: false,
        sendBlockedReason: null,
        stopping: true
      })
    ).toEqual({
      kind: 'steerHeldCard',
      messageId: 'q1',
      disabled: true,
      disabledReason: { kind: 'stopping' }
    })

    // Agent mail leading the queue hides steer target to preserve global FIFO.
    expect(
      selectSignInSendTarget({
        launch: baseLaunch,
        queue: { ...baseQueue, mailLeads: true },
        hasLoginCommand: false,
        sendBlockedReason: null,
        stopping: false
      })
    ).toBeNull()

    // Non-head returned card (cards[0] is waiting) is NOT promoted past the head.
    expect(
      selectSignInSendTarget({
        launch: baseLaunch,
        queue: {
          ...baseQueue,
          cards: [
            returnedCard({ messageId: 'q0', state: 'waiting', hold: 'turn' }),
            returnedCard({ messageId: 'q1', position: 1 })
          ]
        },
        hasLoginCommand: false,
        sendBlockedReason: null,
        stopping: false
      })
    ).toBeNull()

    // Unknown untyped legacy prose rejection omits Send target.
    expect(
      selectSignInSendTarget({
        launch: baseLaunch,
        queue: {
          ...baseQueue,
          cards: [
            returnedCard({
              returnedReason: 'Some opaque legacy backend error string',
              returnedRejection: undefined
            })
          ]
        },
        hasLoginCommand: false,
        sendBlockedReason: null,
        stopping: false
      })
    ).toBeNull()
  })
})
