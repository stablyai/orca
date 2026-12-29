import { describe, expect, it } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalRenderItem,
  type AgentJournalSubmission
} from '../journal/agent-session-journal-types'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../journal/agent-session-journal-item-key'
import {
  automaticSwitchMovedToSentence,
  automaticSwitchNoteClientMessageId
} from '../journal/automatic-switch-note'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../journal/agent-session-turn-notice'
import { selectStructuredAgentTurnBars } from './structured-agent-session-turn-timing'

const TURN_1 = agentJournalItemKey({
  provider: 'claude',
  sessionId: 'sess-1',
  uuid: 'turn-1'
})
const TURN_2 = agentJournalItemKey({
  provider: 'claude',
  sessionId: 'sess-1',
  uuid: 'turn-2'
})
const PERSON_SEND = 'client-message-1'
const AUTO_CONTINUE = '0000000002000-0123456789abcdef0123456789abcdef'
const PERSON_CONTINUE = 'client-message-2'

function row(
  itemId: string,
  sequence: number,
  body: AgentJournalItemBody,
  turnScope: AgentJournalRenderItem['turnScope'] = AGENT_JOURNAL_THREAD_SCOPE
): AgentJournalRenderItem {
  return { itemId, sequence, body, revision: 0, observedAt: 1_000 + sequence, turnScope }
}

function userMessage(clientMessageId: string, sequence: number): AgentJournalRenderItem {
  return row(agentJournalSubmissionKey(clientMessageId), sequence, {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: clientMessageId }]
  })
}

function failedTurn(
  turnItemId: string,
  openerClientMessageId: string,
  sequence: number,
  startedAt: number
): AgentJournalRenderItem {
  return row(
    turnItemId,
    sequence,
    {
      kind: 'turn',
      turnId: turnItemId,
      userItemId: agentJournalSubmissionKey(openerClientMessageId),
      state: 'completed',
      outcome: 'failure',
      startedAt,
      completedAt: startedAt + 60_000
    },
    { kind: 'turn', turnItemId }
  )
}

function switchNote(
  turnItemId: string,
  text: string,
  sequence: number,
  hop?: number
): AgentJournalRenderItem {
  const base = automaticSwitchNoteClientMessageId(turnItemId)
  return row(agentJournalSubmissionKey(hop === undefined ? base : `${base}:${hop}`), sequence, {
    kind: 'status',
    text,
    tone: 'notice',
    presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION
  })
}

function submission(
  clientMessageId: string,
  origin: 'client' | 'host',
  extra: Partial<AgentJournalSubmission> = {}
): AgentJournalSubmission {
  return {
    clientMessageId,
    fence: 1,
    payloadFingerprint: `fp:${clientMessageId}`,
    dispatchState: 'accepted',
    providerItemId: null,
    reason: null,
    submittedAt: 1_000,
    resolvedAt: 1_100,
    origin,
    ...(origin === 'client' ? { source: { kind: 'user' } } : {}),
    ...extra
  }
}

function journalAfterSwitch(
  secondOpener: string,
  secondSubmission: AgentJournalSubmission,
  onwardText: string
) {
  const items = [
    userMessage(PERSON_SEND, 1),
    failedTurn(TURN_1, PERSON_SEND, 2, 1_000),
    switchNote(TURN_1, automaticSwitchMovedToSentence('b@example.com'), 3),
    userMessage(secondOpener, 4),
    failedTurn(TURN_2, secondOpener, 5, 100_000),
    switchNote(TURN_1, onwardText, 6, 1)
  ]
  const submissions = [submission(PERSON_SEND, 'client'), secondSubmission]
  return { items, submissions }
}

const ONWARD_MOVED = "b@example.com isn't signed in. Switched to c@example.com."
const ONWARD_STOPPED =
  'b@example.com is signed out, and no other Claude account is ready. Sign in to b@example.com to continue.'

describe('turn bars across an onward automatic account switch', () => {
  it('folds both the first failed turn and the automatic continue that failed before the onward hop', () => {
    const { items, submissions } = journalAfterSwitch(
      AUTO_CONTINUE,
      submission(AUTO_CONTINUE, 'host'),
      ONWARD_MOVED
    )
    const { settledTurns } = selectStructuredAgentTurnBars(items, submissions, null)
    expect(settledTurns.get(agentJournalSubmissionKey(PERSON_SEND))).toBeNull()
    expect(settledTurns.get(agentJournalSubmissionKey(AUTO_CONTINUE))).toBeNull()
  })

  it('keeps the automatic continue bar when the hop note says the chat stopped', () => {
    const { items, submissions } = journalAfterSwitch(
      AUTO_CONTINUE,
      submission(AUTO_CONTINUE, 'host'),
      ONWARD_STOPPED
    )
    const { settledTurns } = selectStructuredAgentTurnBars(items, submissions, null)
    expect(settledTurns.get(agentJournalSubmissionKey(PERSON_SEND))).toBeNull()
    expect(settledTurns.get(agentJournalSubmissionKey(AUTO_CONTINUE))).toMatchObject({
      verdict: 'failure'
    })
  })

  it('keeps the failed turn bar when a person started that turn', () => {
    const { items, submissions } = journalAfterSwitch(
      PERSON_CONTINUE,
      submission(PERSON_CONTINUE, 'client'),
      ONWARD_MOVED
    )
    const { settledTurns } = selectStructuredAgentTurnBars(items, submissions, null)
    expect(settledTurns.get(agentJournalSubmissionKey(PERSON_SEND))).toBeNull()
    expect(settledTurns.get(agentJournalSubmissionKey(PERSON_CONTINUE))).toMatchObject({
      verdict: 'failure'
    })
  })

  it("keeps the failed turn bar when a person's queued message drained onto the switched account", () => {
    const { items, submissions } = journalAfterSwitch(
      PERSON_CONTINUE,
      submission(PERSON_CONTINUE, 'host', { source: undefined, queuedMessageId: 'queued-1' }),
      ONWARD_MOVED
    )
    const { settledTurns } = selectStructuredAgentTurnBars(items, submissions, null)
    expect(settledTurns.get(agentJournalSubmissionKey(PERSON_CONTINUE))).toMatchObject({
      verdict: 'failure'
    })
  })
})
