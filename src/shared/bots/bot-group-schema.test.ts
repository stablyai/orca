import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../native-chat/native-chat-types'
import { botGroupTurnAnswerMessageId, withBotGroupTurnAnswer } from './bot-group-schema'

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

describe('botGroupTurnAnswerMessageId', () => {
  it('resolves a deduplicated peer answer to the projected row that said it', () => {
    const answerProse = assistantRow('msg-42', [{ type: 'text', text: 'The answer is 42.' }])
    const rows = withBotGroupTurnAnswer([answerProse, tool], {
      operationId: 'turn-1',
      answer: '42',
      reply: null
    })
    expect(rows).toEqual([answerProse, tool])
    expect(botGroupTurnAnswerMessageId(rows, { operationId: 'turn-1', answer: '42' })).toBe(
      'msg-42'
    )
  })

  it('returns undefined when the synthetic answer row exists', () => {
    const other = assistantRow('msg-other', [{ type: 'text', text: 'Checking 142 files.' }])
    const rows = withBotGroupTurnAnswer([other, tool], {
      operationId: 'turn-1',
      answer: '42',
      reply: null
    })
    expect(rows.some((row) => row.id === 'turn-1:answer')).toBe(true)
    expect(
      botGroupTurnAnswerMessageId(rows, { operationId: 'turn-1', answer: '42' })
    ).toBeUndefined()
  })

  it('returns a row participating in an aggregate answer match rather than a trailing non-matching row', () => {
    const alpha = assistantRow('msg-alpha', [{ type: 'text', text: 'Alpha' }])
    const beta = assistantRow('msg-beta', [{ type: 'text', text: 'Beta' }])
    const done = assistantRow('msg-done', [{ type: 'text', text: 'Done' }])
    const rows = withBotGroupTurnAnswer([alpha, beta, done], {
      operationId: 'turn-1',
      answer: 'Alpha\nBeta',
      reply: null
    })
    expect(rows).toEqual([alpha, beta, done])
    expect(
      botGroupTurnAnswerMessageId(rows, { operationId: 'turn-1', answer: 'Alpha\nBeta' })
    ).toBe('msg-beta')
  })
})
