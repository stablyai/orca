import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../native-chat/native-chat-types'
import { botGroupTurnReplyText, withBotGroupTurnAnswer } from './bot-group-schema'

function assistantRow(id: string, blocks: NativeChatMessage['blocks']): NativeChatMessage {
  return { id, role: 'assistant', blocks, timestamp: null, source: 'transcript' }
}

const tool = assistantRow('tool-1', [
  { type: 'tool-call', callId: 'call-1', name: 'Read', input: {} }
])
const prose = assistantRow('reply-1', [{ type: 'text', text: 'The notes are ready.' }])
const quietMarker = assistantRow('reply-1', [{ type: 'text', text: '**NO_REPLY**' }])
const turn = { operationId: 'turn-1', reply: 'The notes are ready.' }
const savedReply = assistantRow('turn-1:answer', [{ type: 'text', text: 'The notes are ready.' }])

describe('withBotGroupTurnAnswer', () => {
  it('keeps a saved reply and a peer answer in independent Markdown rows after recovery', () => {
    const reply = '~~~text\noutput'
    const answer = '**Ready** [Report](https://example.org/report)'
    const saved = { ...turn, reply, answer }
    const replyRow = assistantRow('turn-1:reply', [{ type: 'text', text: reply }])
    const answerRow = assistantRow('turn-1:answer', [{ type: 'text', text: answer }])
    expect(withBotGroupTurnAnswer([tool], saved)).toEqual([tool, replyRow, answerRow])
    expect(withBotGroupTurnAnswer([], saved)).toEqual([replyRow, answerRow])
    expect(botGroupTurnReplyText(reply, answer)).toBe(`${reply}\n\n${answer}`)
  })

  it('closes a tool-only journal with the saved reply', () => {
    expect(withBotGroupTurnAnswer([tool], turn)).toEqual([tool, savedReply])
  })

  it('does not repeat the saved reply when the journal shows its prose', () => {
    expect(withBotGroupTurnAnswer([tool, prose], turn)).toEqual([tool, prose])
  })

  it('does not redraw journal prose that was folded away', () => {
    expect(withBotGroupTurnAnswer([tool], turn, [tool, prose])).toEqual([tool])
  })

  it('keeps the saved reply when the journal only holds a quiet marker', () => {
    expect(withBotGroupTurnAnswer([tool], turn, [tool, quietMarker])).toEqual([tool, savedReply])
  })

  it('draws nothing for a quiet saved reply', () => {
    expect(withBotGroupTurnAnswer([tool], { ...turn, reply: '**NO_REPLY**' })).toEqual([tool])
  })

  it('does not repeat an answer the saved reply already says', () => {
    expect(withBotGroupTurnAnswer([tool], { ...turn, answer: 'The notes are ready.' })).toEqual([
      tool,
      savedReply
    ])
  })
})
