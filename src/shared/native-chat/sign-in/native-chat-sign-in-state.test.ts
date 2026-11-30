import { describe, expect, it } from 'vitest'
import { agentSessionFailureWords } from '../../agent-session/failures/agent-session-failure-words'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../agent-session/journal/agent-session-journal-types'
import type { QueuedMessageCard } from '../../agent-session/view/structured-agent-session-queued-cards'
import {
  resolveLatestUnresolvedSignInFailureRow,
  resolveReturnedCardRefusal,
  selectSignInSendTarget
} from './native-chat-sign-in-state'

function rejectedSub(
  overrides: Partial<AgentJournalSubmission> & { clientMessageId: string }
): AgentJournalSubmission {
  return {
    fence: 1,
    payloadFingerprint: 'fp',
    dispatchState: 'rejected',
    providerItemId: null,
    reason: 'Not signed in',
    rejection: { kind: 'notSignedIn' },
    submittedAt: 1000,
    resolvedAt: 1010,
    ...overrides
  }
}

function returnedCard(overrides: Partial<QueuedMessageCard> = {}): QueuedMessageCard {
  return {
    messageId: 'q-1',
    position: 0,
    text: 'Continue the refactor',
    state: 'returned',
    hold: 'returned',
    returnedReason: null,
    returnedRejection: { kind: 'notSignedIn' },
    ...overrides
  }
}

describe('sign-in refusal identity and send-target invariants', () => {
  it('pairs returned cards on queuedMessageId / keptAsQueuedMessageId / clientMessageId and preserves monotonic watermark across pruning', () => {
    const first = rejectedSub({
      clientMessageId: 'sub-1',
      keptAsQueuedMessageId: 'q-1',
      submittedSequence: 5,
      submittedAt: 1000,
      resolvedAt: 1010
    })
    const r1 = resolveReturnedCardRefusal('q-1', [first], undefined, false)
    expect(r1.token).toBe('queue:q-1:sub-1:0')
    expect(r1.isNewRefusal).toBe(false)

    // Retry mints a fresh clientMessageId linked via queuedMessageId.
    const second = rejectedSub({
      clientMessageId: 'sub-2',
      queuedMessageId: 'q-1',
      submittedSequence: 8,
      submittedAt: 2000,
      resolvedAt: 2010
    })
    const r2 = resolveReturnedCardRefusal('q-1', [first, second], r1.watermark, false)
    expect(r2.token).toBe('queue:q-1:sub-2:0')
    expect(r2.isNewRefusal).toBe(true)

    // Pruning sub-2 (leaving only older sub-1) MUST NOT regress to sub-1 or emit a spurious new refusal.
    const pruned = resolveReturnedCardRefusal('q-1', [first], r2.watermark, false)
    expect(pruned.token).toBe('queue:q-1:sub-2:0')
    expect(pruned.isNewRefusal).toBe(false)

    // Local send -> null edge advances cleanly even when submissions were pruned.
    const edge = resolveReturnedCardRefusal('q-1', [], pruned.watermark, true)
    expect(edge.token).toBe('queue:q-1:sub-2:1')
    expect(edge.isNewRefusal).toBe(true)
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
    // Older notSignedIn resolved by turn-ok; cliMissing is not a sign-in failure.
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

  it('enforces launch precedence, global FIFO (mailLeads + cards[0]), combined sendBlockedReason, and omits unknown legacy prose', () => {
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
        sendBlockedReason: 'Checking host…',
        stopping: false
      })
    ).toEqual({
      kind: 'retryLaunch',
      hasFirstMessage: true,
      disabled: true,
      disabledReason: 'Checking host…'
    })

    // mailLeads blocks selecting cards[0] to preserve global FIFO.
    expect(
      selectSignInSendTarget({
        launch: baseLaunch,
        queue: { ...baseQueue, mailLeads: true },
        hasLoginCommand: false,
        sendBlockedReason: null,
        stopping: false
      })
    ).toBeNull()

    // Non-head returned card is not skipped over a preceding waiting card.
    expect(
      selectSignInSendTarget({
        launch: baseLaunch,
        queue: {
          ...baseQueue,
          cards: [
            returnedCard({ messageId: 'q-wait', state: 'waiting', hold: 'turn' }),
            returnedCard({ messageId: 'q-2' })
          ]
        },
        hasLoginCommand: false,
        sendBlockedReason: null,
        stopping: false
      })
    ).toBeNull()

    // Unknown / legacy prose without a typed sign-in kind omits Send.
    expect(
      selectSignInSendTarget({
        launch: baseLaunch,
        queue: {
          ...baseQueue,
          cards: [
            returnedCard({ returnedRejection: undefined, returnedReason: 'some legacy text' })
          ]
        },
        hasLoginCommand: false,
        sendBlockedReason: null,
        stopping: false
      })
    ).toBeNull()

    // Head returned sign-in card is selected when FIFO-clear and unblocked.
    expect(
      selectSignInSendTarget({
        launch: baseLaunch,
        queue: baseQueue,
        hasLoginCommand: false,
        sendBlockedReason: null,
        stopping: false
      })
    ).toEqual({
      kind: 'steerHeldCard',
      messageId: 'q-1',
      disabled: false,
      disabledReason: null
    })
  })
})
