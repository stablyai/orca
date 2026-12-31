import { expect, it } from 'vitest'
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

const optimistic: never[] = []
const steer: AgentJournalRenderItem = {
  itemId: agentJournalSubmissionKey('m2'),
  revision: 1,
  sequence: 2,
  observedAt: 2,
  turnScope: TURN_SCOPE,
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Correction' }] }
}
const reply: AgentJournalRenderItem = {
  ...steer,
  itemId: 'reply',
  sequence: 3,
  body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Working' }] }
}
const stop: AgentJournalRenderItem = {
  ...steer,
  itemId: agentJournalItemKey(structuredAgentSessionStopNoteIdentity('m1')),
  sequence: 4,
  body: { kind: 'status', text: STOP_NOTE_CANCELLATION_REQUESTED }
}

it('clears unread on Stop before the pending submission changes', () => {
  const project = createStructuredAgentSessionMessageProjection()
  const submissions: AgentJournalSubmission[] = [
    {
      clientMessageId: 'm2',
      fence: 1,
      payloadFingerprint: 'm2',
      dispatchState: 'pending',
      providerItemId: null,
      reason: null,
      submittedAt: 2,
      resolvedAt: null
    }
  ]
  const before = project([steer, reply], optimistic, submissions)
  expect(before[0]?.unreadSteer).toBe(true)
  const streamed: AgentJournalRenderItem = {
    ...reply,
    revision: 2,
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Working hard' }] }
  }
  expect(project([steer, streamed], optimistic, submissions)[0]).toBe(before[0])
  const stopped = project([steer, streamed, stop], optimistic, submissions)
  expect(stopped[0]?.id).toBe(steer.itemId)
  expect(stopped[0]?.unreadSteer).toBeUndefined()
})
