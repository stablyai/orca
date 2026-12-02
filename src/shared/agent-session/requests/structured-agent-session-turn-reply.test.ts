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
const diff: AgentJournalItemBody = {
  kind: 'diff',
  path: 'a.ts',
  patch: { head: '', byteLength: 0, digest: '', truncated: false }
}

function botReply(bodies: AgentJournalItemBody[]) {
  const items: AgentJournalRenderItem[] = bodies.map((body, n) => ({
    itemId: `i${n}`,
    revision: 1,
    sequence: n,
    observedAt: 0,
    body,
    turnScope: { kind: 'turn', turnItemId: 't' }
  }))
  const { botProse } = structuredAgentSessionTurnReply(items, 't')
  return connectorReplyTurnOutcome({ outcome: 'success', prose: botProse, bot: true })
}

const answered = (prose: string) => ({ outcome: 'answered', prose })
const quiet = { outcome: 'quiet' }

describe('structuredAgentSessionTurnReply bot answer', () => {
  // A bot wrote its answer, then ended with a separate message of only NO_REPLY: the thread
  // never got the answer.
  it.each([
    ['one quiet message', [call, say('The report.'), say('\n\nNO_REPLY')]],
    ['several quiet messages', [say('The report.'), say('NO_REPLY'), say('**NO_REPLY.**')]],
    ['a dressed marker', [say('The report.'), say('> NO_REPLY')]],
    ['a repeated marker', [say('The report.'), say('NO_REPLY NO_REPLY')]]
  ])('keeps an answer followed by %s', (_, bodies) => {
    expect(botReply(bodies)).toEqual(answered('The report.'))
  })

  it('joins a reply written in several messages, dropping only the trailing marker', () => {
    expect(botReply([call, say('Part one.'), say('Part two. NO_REPLY')])).toEqual(
      answered('Part one.\n\nPart two.')
    )
  })

  it('drops a marker that ends an earlier part of the reply', () => {
    expect(botReply([say('Part one. NO_REPLY'), say('Part two.')])).toEqual(
      answered('Part one.\n\nPart two.')
    )
  })

  it.each([
    ['the marker alone', [say('NO_REPLY')]],
    ['the marker twice', [say('NO_REPLY'), say('NO_REPLY')]],
    ['the marker after a tool call', [say('Reacting.'), call, say('NO_REPLY')]],
    ['the marker after a diff', [say('Editing.'), diff, say('NO_REPLY')]]
  ])('stays quiet for %s', (_, bodies) => {
    expect(botReply(bodies)).toEqual(quiet)
  })
})
