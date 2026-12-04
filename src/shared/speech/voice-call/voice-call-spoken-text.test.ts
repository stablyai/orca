import { describe, expect, it } from 'vitest'
import { voiceCallSpeechChunks, voiceCallSpokenText } from './voice-call-spoken-text'

describe('voiceCallSpokenText', () => {
  it('keeps prose and drops code, tables, images and bare URLs', () => {
    const markdown = [
      '## Done',
      '',
      'I fixed **two** bugs in `parser.ts`, see [the PR](https://example.com/pr/1)',
      '',
      '```ts',
      'const x = 1',
      '```',
      '',
      '| a | b |',
      '| - | - |',
      '| 1 | 2 |',
      '',
      '- First item',
      '- Second item!',
      '',
      '![chart](chart.png)',
      '',
      'Details: https://example.com/long/url'
    ].join('\n')
    expect(voiceCallSpokenText(markdown)).toBe(
      'Done. I fixed two bugs in parser.ts, see the PR. First item. Second item! Details:'
    )
  })
})

describe('voiceCallSpeechChunks', () => {
  it('splits at sentence ends without losing words', () => {
    const text = 'One two three. Four five six. Seven.'
    const chunks = voiceCallSpeechChunks(text, 16)
    expect(chunks).toEqual(['One two three.', 'Four five six.', 'Seven.'])
    expect(chunks.join(' ')).toBe(text)
  })

  it('keeps file names and decimals inside their sentence', () => {
    expect(voiceCallSpeechChunks('See parser.ts now. Version 2.5 is out!', 220, false)).toEqual([
      'See parser.ts now.',
      'Version 2.5 is out!'
    ])
  })

  it('splits a sentence longer than the limit at word boundaries', () => {
    expect(voiceCallSpeechChunks('alpha beta gamma delta', 11)).toEqual([
      'alpha beta',
      'gamma delta'
    ])
  })

  it('keeps each sentence its own piece when not packing', () => {
    expect(voiceCallSpeechChunks('One. Two. Three.', 220, false)).toEqual([
      'One.',
      'Two.',
      'Three.'
    ])
    expect(voiceCallSpeechChunks('One. Two. Three.')).toEqual(['One. Two. Three.'])
  })
})
