import { describe, expect, it } from 'vitest'
import type { NativeChatBlock, NativeChatToolCallBlock } from '../../native-chat-types'
import { splitNativeChatBlocks } from '../../tools/native-chat-tool-fold'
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

describe('a question asked without waiting', () => {
  const day = 'Which day should the newsletter go out?'
  const sign = 'Who should sign it?'
  const text = (words: string): NativeChatBlock => ({ type: 'text', text: words })
  const ask = (...titles: string[]): NativeChatToolCallBlock => ({
    type: 'tool-call',
    name: 'request_user_input_async',
    callId: 'ask-1',
    input: { questions: titles.map((title) => ({ title, options: ['Friday', 'Monday'] })) }
  })

  const claudeAsk: NativeChatBlock = {
    type: 'tool-call',
    name: 'AskUserQuestion',
    callId: 'ask-1',
    input: {
      questions: [
        { question: day, header: 'Day', options: [{ label: 'Friday' }], multiSelect: false }
      ]
    }
  }

  it.each<[string, NativeChatBlock[], 'row' | 'text only']>([
    [
      'written whole, with its choices',
      [text(`${day}\n- Friday\n- Monday`), ask(day)],
      'text only'
    ],
    ['several, all written', [text(`${day}\n\n${sign}`), ask(day, sign)], 'text only'],
    ['no text', [ask(day)], 'row'],
    ['blank text', [text(' \n'), ask(day)], 'row'],
    ['text cut short', [text(day.slice(0, 20)), ask(day)], 'row'],
    ['question changed', [text('Which day should the letter go out?'), ask(day)], 'row'],
    ['other words only', [text('The draft is ready.'), ask(day)], 'row'],
    ['several, one not written', [text(day), ask(day, sign)], 'row'],
    ['unreadable question', [text(day), ask()], 'row'],
    ['a tool that waits for its answer', [text(day), claudeAsk], 'row']
  ])('never disappears: %s', (_, blocks, shown) => {
    const { prose, tools } = splitNativeChatBlocks(blocks)
    expect(tools).toEqual(shown === 'row' ? [blocks.at(-1)] : [])
    expect(prose).toEqual(blocks.slice(0, -1))
  })

  it('keeps a call that failed, and one with its own result', () => {
    const failed: NativeChatBlock = { ...ask(day), state: 'failed' }
    const result: NativeChatBlock = { type: 'tool-result', callId: 'ask-1', output: 'accepted' }
    expect(splitNativeChatBlocks([text(day), failed]).tools).toEqual([failed])
    expect(splitNativeChatBlocks([text(day), ask(day), result]).tools).toEqual([ask(day), result])
  })

  it('is still shown once when a later command is folded under it', () => {
    const work: NativeChatBlock[] = [
      { type: 'tool-call', name: 'shell', callId: 'run-1', input: { command: 'ls' } },
      { type: 'tool-result', callId: 'run-1', output: 'README.md' }
    ]
    expect(splitNativeChatBlocks([text(day), ask(day), ...work]).tools).toEqual(work)
  })
})
