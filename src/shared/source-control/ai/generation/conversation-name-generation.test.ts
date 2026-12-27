import { describe, expect, it } from 'vitest'
import { sanitizeGeneratedConversationName } from './conversation-name-generation'

describe('sanitizeGeneratedConversationName', () => {
  it('unwraps whole-title markdown emphasis, quotes, and prefixes', () => {
    expect(sanitizeGeneratedConversationName('Title: "Fix login redirect"')).toBe(
      'Fix login redirect'
    )
    expect(sanitizeGeneratedConversationName('**Fix login redirect**')).toBe('Fix login redirect')
    expect(sanitizeGeneratedConversationName('__Fix login redirect__')).toBe('Fix login redirect')
    expect(sanitizeGeneratedConversationName('`Fix login redirect`')).toBe('Fix login redirect')
    expect(sanitizeGeneratedConversationName("'Fix login redirect'")).toBe('Fix login redirect')
    expect(sanitizeGeneratedConversationName('\u201CFix login redirect\u201D')).toBe(
      'Fix login redirect'
    )
    expect(sanitizeGeneratedConversationName('\u2018Fix login redirect\u2019')).toBe(
      'Fix login redirect'
    )
    expect(sanitizeGeneratedConversationName('## **Title: "Fix login"**')).toBe('Fix login')
  })

  it('unwraps single-quoted titles containing word-internal apostrophes', () => {
    expect(sanitizeGeneratedConversationName("'Fix user's login bug'")).toBe("Fix user's login bug")
    expect(sanitizeGeneratedConversationName('\u2018Fix user\u2019s login bug\u2019')).toBe(
      'Fix user\u2019s login bug'
    )
    expect(sanitizeGeneratedConversationName('\u201CFix \u201Cauth\u201D bug\u201D')).toBe(
      'Fix \u201Cauth\u201D bug'
    )
  })

  it('preserves separate delimited spans at both ends of a title', () => {
    expect(sanitizeGeneratedConversationName('`useMemo` vs `useCallback`')).toBe(
      '`useMemo` vs `useCallback`'
    )
    expect(sanitizeGeneratedConversationName('**foo** and **bar**')).toBe('**foo** and **bar**')
    expect(sanitizeGeneratedConversationName('__init__ and __main__')).toBe('__init__ and __main__')
    expect(sanitizeGeneratedConversationName('"foo" vs "bar"')).toBe('"foo" vs "bar"')
    expect(sanitizeGeneratedConversationName("'dev' vs 'prod'")).toBe("'dev' vs 'prod'")
    expect(sanitizeGeneratedConversationName('\u201Cfoo\u201D vs \u201Cbar\u201D')).toBe(
      '\u201Cfoo\u201D vs \u201Cbar\u201D'
    )
    expect(sanitizeGeneratedConversationName('\u2018dev\u2019 vs \u2018prod\u2019')).toBe(
      '\u2018dev\u2019 vs \u2018prod\u2019'
    )
  })

  it('unwraps outer wrappers while keeping inner separate spans intact', () => {
    expect(sanitizeGeneratedConversationName('Title: "**`foo` and `bar`**"')).toBe(
      '`foo` and `bar`'
    )
  })

  it('returns null for empty output or reasoning blocks', () => {
    expect(sanitizeGeneratedConversationName('')).toBeNull()
    expect(sanitizeGeneratedConversationName('""')).toBeNull()
    expect(sanitizeGeneratedConversationName('<think>internal</think>')).toBeNull()
  })
})
