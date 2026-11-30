import { describe, expect, it } from 'vitest'
import type { AgentJournalSubmission } from '../../agent-session/journal/agent-session-journal-types'
import type { QueuedMessageCard } from '../../agent-session/view/structured-agent-session-queued-cards'
import {
  advanceSignInRefusalTracker,
  resolveLatestUnresolvedSignInFailureRow,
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

describe('advanceSignInRefusalTracker invariants', () => {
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

    // C4-F1(a) through advanceSignInRefusalTracker + real resolveLatestUnresolvedSignInFailureRow:
    // Card A (watermark 25) enters 'send'; unrelated B lands at seq 32; Card A's out-of-order
    // rejection (seq 30 < 32) arrives in the SAME render as 'send' -> null -> fires ONCE, no stale edge!
    const allSubsBase = [sub1, sub2, sub3, sub4, unrelatedSubB, sub5]
    const t15 = advanceSignInRefusalTracker(
      t14,
      baseTrackerSnap({
        headCard: signInCard1,
        headPending: 'send',
        activeCardIds: ['q-auth-1'],
        submissions: allSubsBase,
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], allSubsBase, true)
      })
    )
    const subB32 = rejectedSub({
      clientMessageId: 'c-other-b-32',
      queuedMessageId: 'q-other-b',
      submittedSequence: 32
    })
    const subsWithB32 = [...allSubsBase, subB32]
    const t16 = advanceSignInRefusalTracker(
      t15,
      baseTrackerSnap({
        headCard: signInCard1,
        headPending: 'send',
        activeCardIds: ['q-auth-1'],
        submissions: subsWithB32,
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], subsWithB32, true)
      })
    )
    expect(t16.announcementId).toBe(7)
    expect(t16.refusalSeq).toBe(7)

    const subA30 = rejectedSub({
      clientMessageId: 'c-auth-a-30',
      queuedMessageId: 'q-auth-1',
      submittedSequence: 30
    })
    const subsWithA30 = [...subsWithB32, subA30]
    const t17 = advanceSignInRefusalTracker(
      t16,
      baseTrackerSnap({
        headCard: signInCard1,
        headPending: null,
        activeCardIds: ['q-auth-1'],
        submissions: subsWithA30,
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], subsWithA30, true)
      })
    )
    expect(t17.announcementId).toBe(8)
    expect(t17.refusalSeq).toBe(8)
    expect(t17.watermarks.get('q-auth-1')?.pendingLocalEdge).toBe(false)

    // C4-F1(b) through advanceSignInRefusalTracker + real resolveLatestUnresolvedSignInFailureRow:
    // Out-of-order rejection for A (seq 36) arrives ONE RENDER EARLIER while headPending === 'send'
    // after unrelated B raised scope floor to 38 -> Render 1 fires ONCE, Render 2 ('send' -> null)
    // does NOT double-fire, Render 3 remote retry (seq 40) fires ONCE!
    const t18 = advanceSignInRefusalTracker(
      t17,
      baseTrackerSnap({
        headCard: signInCard1,
        headPending: 'send',
        activeCardIds: ['q-auth-1'],
        submissions: subsWithA30,
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], subsWithA30, true)
      })
    )
    const subB38 = rejectedSub({
      clientMessageId: 'c-other-b-38',
      queuedMessageId: 'q-other-b',
      submittedSequence: 38
    })
    const subsWithB38 = [...subsWithA30, subB38]
    const t19 = advanceSignInRefusalTracker(
      t18,
      baseTrackerSnap({
        headCard: signInCard1,
        headPending: 'send',
        activeCardIds: ['q-auth-1'],
        submissions: subsWithB38,
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], subsWithB38, true)
      })
    )
    expect(t19.announcementId).toBe(9)

    const subA36 = rejectedSub({
      clientMessageId: 'c-auth-a-36',
      queuedMessageId: 'q-auth-1',
      submittedSequence: 36
    })
    const subsWithA36 = [...subsWithB38, subA36]
    const t20 = advanceSignInRefusalTracker(
      t19,
      baseTrackerSnap({
        headCard: signInCard1,
        headPending: 'send',
        activeCardIds: ['q-auth-1'],
        submissions: subsWithA36,
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], subsWithA36, true)
      })
    )
    expect(t20.announcementId).toBe(10)
    expect(t20.refusalSeq).toBe(10)
    expect(t20.localSendAccounted.has('q-auth-1')).toBe(true)

    const t21 = advanceSignInRefusalTracker(
      t20,
      baseTrackerSnap({
        headCard: signInCard1,
        headPending: null,
        activeCardIds: ['q-auth-1'],
        submissions: subsWithA36,
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], subsWithA36, true)
      })
    )
    expect(t21.announcementId).toBe(10)
    expect(t21.refusalSeq).toBe(10)
    expect(t21.watermarks.get('q-auth-1')?.pendingLocalEdge).toBe(false)
    expect(t21.localSendAccounted.has('q-auth-1')).toBe(false)

    const subA40 = rejectedSub({
      clientMessageId: 'c-auth-a-40',
      queuedMessageId: 'q-auth-1',
      submittedSequence: 40
    })
    const subsWithA40 = [...subsWithA36, subA40]
    const t22 = advanceSignInRefusalTracker(
      t21,
      baseTrackerSnap({
        headCard: signInCard1,
        headPending: null,
        activeCardIds: ['q-auth-1'],
        submissions: subsWithA40,
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], subsWithA40, true)
      })
    )
    expect(t22.announcementId).toBe(11)
    expect(t22.refusalSeq).toBe(11)

    // C4-F1 fresh card (prev === undefined) through advanceSignInRefusalTracker + real row resolver:
    // Waiting card q-fresh enters 'send' (not in watermarks yet!), then flips to returned with
    // out-of-order seq 39 <= scope floor 40 in the SAME render -> fires ONCE, attemptCount 1,
    // pendingLocalEdge false; subsequent remote retry (seq 45) fires ONCE!
    const freshWaiting = returnedCard({ messageId: 'q-fresh', state: 'waiting', hold: 'turn' })
    const freshReturned = returnedCard({ messageId: 'q-fresh' })
    const t23 = advanceSignInRefusalTracker(
      t22,
      baseTrackerSnap({
        headCard: freshWaiting,
        headPending: 'send',
        activeCardIds: ['q-fresh', 'q-auth-1'],
        submissions: subsWithA40,
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], subsWithA40, true)
      })
    )
    expect(t23.watermarks.has('q-fresh')).toBe(false)

    const subFresh39 = rejectedSub({
      clientMessageId: 'c-fresh-39',
      queuedMessageId: 'q-fresh',
      submittedSequence: 39
    })
    const subsWithFresh39 = [...subsWithA40, subFresh39]
    const t24 = advanceSignInRefusalTracker(
      t23,
      baseTrackerSnap({
        headCard: freshReturned,
        headPending: null,
        activeCardIds: ['q-fresh', 'q-auth-1'],
        submissions: subsWithFresh39,
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], subsWithFresh39, true)
      })
    )
    expect(t24.announcementId).toBe(12)
    expect(t24.refusalSeq).toBe(12)
    expect(t24.watermarks.get('q-fresh')?.attemptCount).toBe(1)
    expect(t24.watermarks.get('q-fresh')?.pendingLocalEdge).toBe(false)

    const subFresh45 = rejectedSub({
      clientMessageId: 'c-fresh-45',
      queuedMessageId: 'q-fresh',
      submittedSequence: 45
    })
    const subsWithFresh45 = [...subsWithFresh39, subFresh45]
    const t25 = advanceSignInRefusalTracker(
      t24,
      baseTrackerSnap({
        headCard: freshReturned,
        headPending: null,
        activeCardIds: ['q-fresh', 'q-auth-1'],
        submissions: subsWithFresh45,
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], subsWithFresh45, true)
      })
    )
    expect(t25.announcementId).toBe(13)
    expect(t25.refusalSeq).toBe(13)

    // C4-F3T/F4 pruning: deleting q-fresh prunes its map entries while preserving highestObservedSequence
    // so reintroducing q-fresh at old seq 45 never invents a refusal; in-flight head changes keep active cards.
    const t26 = advanceSignInRefusalTracker(
      t25,
      baseTrackerSnap({
        headCard: signInCard1,
        headPending: null,
        activeCardIds: ['q-auth-1'],
        submissions: subsWithFresh45,
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], subsWithFresh45, true)
      })
    )
    expect(t26.watermarks.has('q-fresh')).toBe(false)
    expect(t26.prevHeadPending.has('q-fresh')).toBe(false)
    expect(t26.highestObservedSequence).toBe(45)

    const t27 = advanceSignInRefusalTracker(
      t26,
      baseTrackerSnap({
        headCard: freshReturned,
        headPending: null,
        activeCardIds: ['q-fresh', 'q-auth-1'],
        submissions: subsWithFresh45,
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], subsWithFresh45, true)
      })
    )
    expect(t27.announcementId).toBe(13)
    expect(t27.refusalSeq).toBe(13)

    // C5-1T (Terra): waiting/send -> journal arrival while STILL waiting -> returned/send -> null = EXACTLY 1 fire!
    const waitCard = returnedCard({ messageId: 'q-wait-c5', state: 'waiting', hold: 'turn' })
    const waitReturned = returnedCard({ messageId: 'q-wait-c5' })
    const t28 = advanceSignInRefusalTracker(
      t27,
      baseTrackerSnap({
        headCard: waitCard,
        headPending: 'send',
        activeCardIds: ['q-wait-c5'],
        submissions: subsWithFresh45,
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], subsWithFresh45, true)
      })
    )
    const subWait50 = rejectedSub({
      clientMessageId: 'c-wait-50',
      queuedMessageId: 'q-wait-c5',
      submittedSequence: 50
    })
    const subsWithWait50 = [...subsWithFresh45, subWait50]
    const t29 = advanceSignInRefusalTracker(
      t28,
      baseTrackerSnap({
        headCard: waitCard,
        headPending: 'send',
        activeCardIds: ['q-wait-c5'],
        submissions: subsWithWait50,
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], subsWithWait50, true)
      })
    )
    expect(t29.announcementId).toBe(14)
    expect(t29.refusalSeq).toBe(14)

    const t30 = advanceSignInRefusalTracker(
      t29,
      baseTrackerSnap({
        headCard: waitReturned,
        headPending: 'send',
        activeCardIds: ['q-wait-c5'],
        submissions: subsWithWait50,
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], subsWithWait50, true)
      })
    )
    expect(t30.announcementId).toBe(14)
    expect(t30.refusalSeq).toBe(14)

    const t31 = advanceSignInRefusalTracker(
      t30,
      baseTrackerSnap({
        headCard: waitReturned,
        headPending: null,
        activeCardIds: ['q-wait-c5'],
        submissions: subsWithWait50,
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], subsWithWait50, true)
      })
    )
    expect(t31.announcementId).toBe(14)
    expect(t31.refusalSeq).toBe(14)

    // C5-1T (Neon Shape A): in-flight HEAD change (qA send -> qB becomes head while qA fails -> qA back at head) = EXACTLY 1 fire + later retry fires!
    const qBCard = returnedCard({ messageId: 'q-other-b', state: 'waiting', hold: 'turn' })
    const t32 = advanceSignInRefusalTracker(
      t31,
      baseTrackerSnap({
        headCard: waitReturned,
        headPending: 'send',
        trackedCards: [
          { card: waitReturned, pending: 'send' },
          { card: qBCard, pending: null }
        ],
        activeCardIds: ['q-wait-c5', 'q-other-b'],
        submissions: subsWithWait50,
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], subsWithWait50, true)
      })
    )
    const subWait55 = rejectedSub({
      clientMessageId: 'c-wait-55',
      queuedMessageId: 'q-wait-c5',
      submittedSequence: 55
    })
    const subsWithWait55 = [...subsWithWait50, subWait55]
    const t33 = advanceSignInRefusalTracker(
      t32,
      baseTrackerSnap({
        headCard: qBCard,
        headPending: null,
        trackedCards: [
          { card: qBCard, pending: null },
          { card: waitReturned, pending: 'send' }
        ],
        activeCardIds: ['q-other-b', 'q-wait-c5'],
        submissions: subsWithWait55,
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], subsWithWait55, true)
      })
    )
    expect(t33.announcementId).toBe(15)
    expect(t33.refusalSeq).toBe(15)

    const t34 = advanceSignInRefusalTracker(
      t33,
      baseTrackerSnap({
        headCard: waitReturned,
        headPending: null,
        trackedCards: [{ card: waitReturned, pending: null }],
        activeCardIds: ['q-wait-c5'],
        submissions: subsWithWait55,
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], subsWithWait55, true)
      })
    )
    expect(t34.announcementId).toBe(15)
    expect(t34.refusalSeq).toBe(15)

    const subWait60 = rejectedSub({
      clientMessageId: 'c-wait-60',
      queuedMessageId: 'q-wait-c5',
      submittedSequence: 60
    })
    const subsWithWait60 = [...subsWithWait55, subWait60]
    const t35 = advanceSignInRefusalTracker(
      t34,
      baseTrackerSnap({
        headCard: waitReturned,
        headPending: null,
        activeCardIds: ['q-wait-c5'],
        submissions: subsWithWait60,
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], subsWithWait60, true)
      })
    )
    expect(t35.announcementId).toBe(16)
    expect(t35.refusalSeq).toBe(16)

    // C5-2N: hand-off snapshot hides q-handoff from activeCardIds for 1 render while in flight, then returns with out-of-order seq 58 <= floor 60 -> fires ONCE!
    const handoffWait = returnedCard({ messageId: 'q-handoff', state: 'waiting', hold: 'turn' })
    const handoffReturned = returnedCard({ messageId: 'q-handoff' })
    const t36 = advanceSignInRefusalTracker(
      t35,
      baseTrackerSnap({
        headCard: handoffWait,
        headPending: 'send',
        activeCardIds: ['q-handoff'],
        submissions: subsWithWait60,
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], subsWithWait60, true)
      })
    )
    const t37 = advanceSignInRefusalTracker(
      t36,
      baseTrackerSnap({
        headCard: undefined,
        headPending: null,
        activeCardIds: [],
        submissions: subsWithWait60,
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], subsWithWait60, true)
      })
    )
    expect(t37.localSendBaselineSeq.has('q-handoff')).toBe(true)

    const subHandoff58 = rejectedSub({
      clientMessageId: 'c-handoff-58',
      queuedMessageId: 'q-handoff',
      submittedSequence: 58
    })
    const subsWithHandoff58 = [...subsWithWait60, subHandoff58]
    const t38 = advanceSignInRefusalTracker(
      t37,
      baseTrackerSnap({
        headCard: handoffReturned,
        headPending: null,
        activeCardIds: ['q-handoff'],
        submissions: subsWithHandoff58,
        unresolvedRow: resolveLatestUnresolvedSignInFailureRow([], subsWithHandoff58, true)
      })
    )
    expect(t38.announcementId).toBe(17)
    expect(t38.refusalSeq).toBe(17)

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
})
