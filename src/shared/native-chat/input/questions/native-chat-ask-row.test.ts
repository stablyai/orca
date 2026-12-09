import { describe, expect, it } from 'vitest'
import type { NativeChatBlock } from '../../native-chat-types'
import { nativeChatAskRunBlocks, nativeChatAskRunSubject } from './native-chat-ask-row'

const ompAsk = (callId: string, input: unknown): NativeChatBlock => ({
  type: 'tool-call',
  name: 'ask',
  input,
  callId
})

describe('OMP ask rows', () => {
  it('reads an OMP form ask as a question row, answered once its result arrives', () => {
    const call = ompAsk('call-1', {
      html: '<form><p>Which base?</p><label><input type="radio" name="base" value="main"> main</label><label><input type="radio" name="base" value="next"> next</label></form>'
    })
    const pending = nativeChatAskRunBlocks([call])
    expect(pending).toEqual({ asks: [call], unansweredAsks: [call], work: [] })
    expect(nativeChatAskRunSubject(pending.asks)).toEqual({ kind: 'question', text: 'Which base?' })

    const answered = nativeChatAskRunBlocks([
      call,
      { type: 'tool-result', callId: 'call-1', output: 'base: main' }
    ])
    expect(answered).toEqual({ asks: [call], unansweredAsks: [], work: [] })
  })

  it('aggregates multiple questions from one OMP form ask', () => {
    const call = ompAsk('call-multi', {
      html: '<form><p>Which base?</p><input type="radio" name="base" value="main"><p>Run checks?</p><input type="checkbox" name="checks" value="lint"></form>'
    })
    const pending = nativeChatAskRunBlocks([call])
    expect(nativeChatAskRunSubject(pending.asks)).toEqual({
      kind: 'questions',
      questions: ['Which base?', 'Run checks?']
    })
  })

  it('keeps an `ask` call without questions as an ordinary tool row', () => {
    const call = ompAsk('call-2', { prompt: 'Summarize the diff' })
    expect(nativeChatAskRunBlocks([call])).toEqual({ asks: [], unansweredAsks: [], work: [call] })
  })
})
