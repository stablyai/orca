import { describe, expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../journal/agent-session-journal-types'
import { connectorReplyTurnOutcome } from '../journal/journal-connector-reply-turn'
import { structuredAgentSessionTurnReply } from './structured-agent-session-turn-reply'

const say = (text: string): AgentJournalItemBody => ({
  kind: 'message',
  role: 'assistant',
  blocks: [{ type: 'text', text }]
})
const call: AgentJournalItemBody = {
  kind: 'tool-call',
  name: 'Bash',
  input: { command: 'orca bot reply --react :+1:' },
  state: 'completed'
}

function turn(bodies: AgentJournalItemBody[]): AgentJournalRenderItem[] {
  return bodies.map((body, n) => ({
    itemId: `i${n}`,
    revision: 1,
    sequence: n,
    observedAt: 0,
    body,
    turnScope: { kind: 'turn', turnItemId: 't' }
  }))
}

function botReply(bodies: AgentJournalItemBody[]) {
  const { botProse } = structuredAgentSessionTurnReply(turn(bodies), 't')
  return connectorReplyTurnOutcome({
    outcome: 'success',
    prose: botProse,
    bot: true
  })
}

describe('structuredAgentSessionTurnReply quiet marker', () => {
  // A bot wrote its answer, then ended with a separate message of only NO_REPLY: the thread
  // never got the answer.
  it('keeps an answer its own next message only marked quiet', () => {
    expect(botReply([call, say('The report.'), say('\n\nNO_REPLY')])).toEqual({
      outcome: 'answered',
      prose: 'The report.'
    })
  })

  it('stays quiet when a tool call sits between the answer and the marker', () => {
    expect(botReply([say('Reacting.'), call, say('NO_REPLY')])).toEqual({
      outcome: 'quiet'
    })
  })

  it('stays quiet when the marker is the only message', () => {
    expect(botReply([call, say('NO_REPLY')])).toEqual({ outcome: 'quiet' })
  })
})
