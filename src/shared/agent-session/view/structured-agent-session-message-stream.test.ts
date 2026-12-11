import { describe, expect, it } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../journal/agent-session-journal-types'
import {
  STOP_NOTE_CANCELLATION_REQUESTED,
  structuredAgentSessionStopNoteIdentity
} from './structured-agent-session-stop-note-identity'
import { createStructuredAgentSessionMessageProjection } from './structured-agent-session-message-stream'

const TURN_ID = agentJournalItemKey({
  provider: 'legacy',
  agent: 'antigravity',
  sessionId: 'sess-1',
  recordId: 'turn-lifecycle:p:acp-1:prompt%3Am1'
})

const TURN_SCOPE = { kind: 'turn' as const, turnItemId: TURN_ID }

function messageItem(
  itemId: string,
  sequence: number,
  role: 'user' | 'assistant',
  text: string,
  turnScope?: AgentJournalRenderItem['turnScope']
): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt: sequence,
    body: { kind: 'message', role, blocks: [{ type: 'text', text }] },
    ...(turnScope ? { turnScope } : {})
  }
}

function stopNoteItem(sequence: number): AgentJournalRenderItem {
  return {
    itemId: agentJournalItemKey(structuredAgentSessionStopNoteIdentity('m1')),
    revision: 1,
    sequence,
    observedAt: sequence,
    body: { kind: 'status', text: STOP_NOTE_CANCELLATION_REQUESTED },
    turnScope: TURN_SCOPE
  }
}

function submission(
  clientMessageId: string,
  dispatchState: AgentJournalSubmission['dispatchState']
): AgentJournalSubmission {
  return {
    clientMessageId,
    fence: 1,
    payloadFingerprint: clientMessageId,
    dispatchState,
    providerItemId: null,
    reason: null,
    submittedAt: 1,
    resolvedAt: dispatchState === 'pending' ? null : 2
  }
}

describe('createStructuredAgentSessionMessageProjection Stop handling', () => {
  it('clears the unread steer label when Stop is appended before submissions change', () => {
    const project = createStructuredAgentSessionMessageProjection()
    const optimistic: never[] = []
    const submissions = [submission('m1', 'accepted'), submission('m2', 'pending')]
    const m1 = messageItem(agentJournalSubmissionKey('m1'), 1, 'user', 'First')
    const m2 = messageItem(agentJournalSubmissionKey('m2'), 2, 'user', 'Follow-up', TURN_SCOPE)
    const reply = messageItem('reply-1', 3, 'assistant', 'Working', TURN_SCOPE)

    const initial = project([m1, m2, reply], optimistic, submissions)
    expect(initial.find((row) => row.id === m2.itemId)?.unreadSteer).toBe(true)

    // Streaming a reply revision while the steer waits reuses earlier rows and keeps the label.
    const streamedReply = messageItem('reply-1', 3, 'assistant', 'Working hard', TURN_SCOPE)
    const streamed = project([m1, m2, streamedReply], optimistic, submissions)
    expect(streamed[0]).toBe(initial[0])
    expect(streamed.find((row) => row.id === m2.itemId)?.unreadSteer).toBe(true)

    // Appending the Stop note with unchanged submissions clears the unread label immediately.
    const stopped = project([m1, m2, streamedReply, stopNoteItem(4)], optimistic, submissions)
    expect(stopped.find((row) => row.id === m2.itemId)?.unreadSteer).toBeUndefined()
  })

  it('reuses prior rows on Stop when the chat has no unread steers', () => {
    const project = createStructuredAgentSessionMessageProjection()
    const optimistic: never[] = []
    const submissions = [submission('m1', 'accepted')]
    const m1 = messageItem(agentJournalSubmissionKey('m1'), 1, 'user', 'First')
    const reply = messageItem('reply-1', 2, 'assistant', 'Working', TURN_SCOPE)

    const before = project([m1, reply], optimistic, submissions)
    const after = project([m1, reply, stopNoteItem(3)], optimistic, submissions)

    expect(after).toHaveLength(3)
    expect(after[0]).toBe(before[0])
    expect(after[1]).toBe(before[1])
  })
})
