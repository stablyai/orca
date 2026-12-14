import { describe, expect, it } from 'vitest'
import { splitSpokenSegments } from './spoken-segments'
import { READ_ALOUD_SEGMENT_MAX_CHARS, READ_ALOUD_SPOKEN_MAX_CHARS } from './read-aloud-limits'

describe('splitSpokenSegments', () => {
  it('keeps short text as one segment', () => {
    expect(splitSpokenSegments('Hello there.')).toEqual(['Hello there.'])
  })

  it('splits at sentence ends and packs sentences up to the cap', () => {
    const s = `One. ${'Two is longer. '.repeat(30)}`
    const parts = splitSpokenSegments(s)
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.every((p) => p.length <= READ_ALOUD_SEGMENT_MAX_CHARS)).toBe(true)
    expect(parts.join(' ').replace(/\s+/g, ' ')).toBe(s.trim().replace(/\s+/g, ' '))
  })

  it('splits at line breaks (block boundaries from the spoken-text walker)', () => {
    expect(splitSpokenSegments('Heading\nBody text.')).toEqual(['Heading', 'Body text.'])
  })

  it('hard-splits an unpunctuated run at a word boundary', () => {
    const parts = splitSpokenSegments('word '.repeat(200))
    expect(parts.length).toBeGreaterThan(1)
    expect(
      parts.every(
        (p) => p.length <= READ_ALOUD_SEGMENT_MAX_CHARS && !p.startsWith(' ') && !p.endsWith(' ')
      )
    ).toBe(true)
    expect(parts.every((p) => /^(word ?)+$/.test(p))).toBe(true)
  })

  it('hard-splits a run with no spaces at the cap', () => {
    const parts = splitSpokenSegments('x'.repeat(READ_ALOUD_SEGMENT_MAX_CHARS * 2 + 5))
    expect(parts.map((p) => p.length)).toEqual([
      READ_ALOUD_SEGMENT_MAX_CHARS,
      READ_ALOUD_SEGMENT_MAX_CHARS,
      5
    ])
  })

  it('ends segments at CJK sentence ends, which have no space after them', () => {
    const parts = splitSpokenSegments('今天天气很好我们去公园吧。'.repeat(40))
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.every((p) => p.length <= READ_ALOUD_SEGMENT_MAX_CHARS && p.endsWith('。'))).toBe(
      true
    )
  })

  it('never cuts an emoji in half', () => {
    const text = `a${'😀'.repeat(READ_ALOUD_SEGMENT_MAX_CHARS)}`
    const parts = splitSpokenSegments(text)
    const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
    expect(parts.some((p) => loneSurrogate.test(p))).toBe(false)
    expect(parts.join('')).toBe(text)
  })

  it('caps total spoken text', () => {
    const parts = splitSpokenSegments('A sentence here. '.repeat(2_000))
    expect(parts.length).toBeGreaterThan(0)
    expect(parts.join(' ').length).toBeLessThanOrEqual(READ_ALOUD_SPOKEN_MAX_CHARS)
  })

  it('returns [] for blank text', () => expect(splitSpokenSegments('  \n ')).toEqual([]))
})
