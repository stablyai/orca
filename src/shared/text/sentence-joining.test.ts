import { describe, expect, it } from 'vitest'
import { finalSentenceStop, sentenceStop } from './sentence-joining'

describe('sentence stops after closing punctuation', () => {
  it('adds the stop after a closing parenthesis or quote when there is no terminal punctuation', () => {
    expect(sentenceStop('Triage issues (GitHub)')).toBe('.')
    expect(finalSentenceStop('Triage issues (GitHub)')).toBe('.')
    expect(finalSentenceStop('She said “done”')).toBe('.')
  })

  it('does not duplicate an existing stop and keeps CJK final stops out', () => {
    expect(sentenceStop('Done.')).toBe('')
    expect(sentenceStop('Done.)')).toBe('')
    expect(sentenceStop('完成”')).toBe('。')
    expect(finalSentenceStop('完成”')).toBe('')
  })
})
