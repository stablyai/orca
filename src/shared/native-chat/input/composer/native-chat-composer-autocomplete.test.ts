import { describe, expect, it } from 'vitest'
import { applyMentionSuggestion, matchMentionTrigger } from './native-chat-composer-autocomplete'

describe('matchMentionTrigger', () => {
  it('triggers after CJK text, fullwidth punctuation, draft start, and ASCII punctuation', () => {
    expect(matchMentionTrigger('帮我看看@ma')).toEqual({ query: 'ma', start: 4 })
    expect(matchMentionTrigger('了解，@ma')).toEqual({ query: 'ma', start: 3 })
    expect(matchMentionTrigger('見て@ma')).toEqual({ query: 'ma', start: 2 })
    expect(matchMentionTrigger('확인@ma')).toEqual({ query: 'ma', start: 2 })
    expect(matchMentionTrigger('@ma')).toEqual({ query: 'ma', start: 0 })
    expect(matchMentionTrigger(' (@ma')).toEqual({ query: 'ma', start: 2 })
  })

  it('stays closed for emails, packages, URL paths, hyphenated identifiers, and plain text', () => {
    expect(matchMentionTrigger('user@example.com')).toBeNull()
    expect(matchMentionTrigger('git@github.com:foo/bar')).toBeNull()
    expect(matchMentionTrigger('react@19')).toBeNull()
    expect(matchMentionTrigger('https://x.com/@user')).toBeNull()
    expect(matchMentionTrigger('foo-bar@x')).toBeNull()
    expect(matchMentionTrigger('hello world')).toBeNull()
  })

  it('preserves spaced mention parity and rejects email prefixes', () => {
    expect(matchMentionTrigger(' @ma')).toEqual({ query: 'ma', start: 1 })
    expect(matchMentionTrigger('帮我看看@eng n', () => true)).toEqual({
      query: 'eng n',
      start: 4
    })
    expect(matchMentionTrigger('user@example com', () => true)).toBeNull()
  })
})

describe('applyMentionSuggestion', () => {
  it('replaces a CJK-adjacent mention while preserving earlier references', () => {
    const draft = '对比@old.ts和@ma'
    expect(applyMentionSuggestion(draft, draft.length, '/tmp/ma.ts', '@ma.ts')).toEqual({
      draft: '对比@old.ts和@ma.ts ',
      caret: '对比@old.ts和@ma.ts '.length
    })
  })
})
