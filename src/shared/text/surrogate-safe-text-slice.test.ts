import { describe, expect, it } from 'vitest'
import {
  clipAtWord,
  ellipsizeCodeUnits,
  sliceAtCodeUnitLimit,
  sliceAtExactCodeUnitLimit,
  sliceAtGraphemeCodeUnitLimit,
  sliceFromCodeUnitStart,
  sliceTailAtCodeUnitLimit
} from './surrogate-safe-text-slice'

const LONE_SURROGATE = /[\uD800-\uDFFF]/u

describe('surrogate-safe slices', () => {
  it('never leaves a lone surrogate at any head, start, or tail cut boundary', () => {
    const sample = '/Users/me/Code Projects/ 🟢 Julian HQ/🚩'
    for (let bound = -1; bound <= sample.length + 2; bound++) {
      const head = sliceAtCodeUnitLimit(sample, bound)
      const tail = sliceTailAtCodeUnitLimit(sample, bound)
      const from = sliceFromCodeUnitStart(sample, bound)
      expect(LONE_SURROGATE.test(head)).toBe(false)
      expect(LONE_SURROGATE.test(tail)).toBe(false)
      expect(LONE_SURROGATE.test(from)).toBe(false)
      if (bound >= 0) {
        expect(head.length).toBeLessThanOrEqual(bound)
        expect(tail.length).toBeLessThanOrEqual(bound)
      }
    }
    expect(sliceAtCodeUnitLimit('a🟢b', 2)).toBe('a')
    expect(sliceAtCodeUnitLimit('a🟢b', 3)).toBe('a🟢')
    expect(sliceFromCodeUnitStart('a🟢b', 2)).toBe('b')
    expect(sliceFromCodeUnitStart('a🟢b', 1)).toBe('🟢b')
    expect(sliceTailAtCodeUnitLimit('a🟢b', 2)).toBe('b')
    expect(sliceTailAtCodeUnitLimit('a🟢b', 3)).toBe('🟢b')
  })

  it('slices on grapheme-cluster boundaries within the UTF-16 code-unit limit', () => {
    expect(sliceAtGraphemeCodeUnitLimit('a👨‍👩‍👧‍👦b', 5)).toBe('a')
    expect(sliceAtGraphemeCodeUnitLimit('a👨‍👩‍👧‍👦b', 12)).toBe('a👨‍👩‍👧‍👦')
    expect(sliceAtGraphemeCodeUnitLimit('a🇺🇸b', 3)).toBe('a')
    expect(sliceAtGraphemeCodeUnitLimit('a🇺🇸b', 5)).toBe('a🇺🇸')
    expect(sliceAtGraphemeCodeUnitLimit('a👍🏽b', 3)).toBe('a')
    expect(sliceAtGraphemeCodeUnitLimit('ae\u0301b', 2)).toBe('a')
    expect(sliceAtGraphemeCodeUnitLimit('ae\u0301b', 3)).toBe('ae\u0301')
  })

  it('looks back from the limit for a whole character, and never gives up the text for it', () => {
    const family = '👨‍👩‍👧‍👦'
    const long = '─'.repeat(5000)
    expect(ellipsizeCodeUnits(`ab${family}`, 6)).toBe('ab…')
    expect(sliceAtCodeUnitLimit(`${long}${family}x`, 5005)).toBe(long)
    expect(sliceAtCodeUnitLimit(`${long}ae\u0301x`, 5002)).toBe(`${long}a`)
    expect(sliceAtCodeUnitLimit('ab\r\nc', 3)).toBe('ab')
    expect(sliceAtCodeUnitLimit(`${family}x`, 3)).toBe('👨\u200d')
    const stacked = `a${'\u0301'.repeat(400)}`
    expect(sliceAtCodeUnitLimit(stacked, 100)).toBe(stacked.slice(0, 100))
    expect(sliceAtExactCodeUnitLimit(`ab${family}`, 6)).toBe('ab👨\u200d')
  })

  it('falls back to a surrogate-safe cut when the first grapheme cluster exceeds the limit', () => {
    expect(sliceAtGraphemeCodeUnitLimit(`e${'\u0301'.repeat(10)}b`, 4)).toBe('e\u0301\u0301\u0301')
    expect(sliceAtGraphemeCodeUnitLimit('👨‍👩‍👧‍👦b', 3)).toBe('👨\u200d')
  })

  it('keeps complete words when a trailing emoji crosses the limit', () => {
    const preview = `${'a'.repeat(119)} ${'b'.repeat(117)}`
    const topic = `${'😀'.repeat(19)}. ${'b'.repeat(37)}`

    expect(clipAtWord(`${preview}👨‍👩‍👧‍👦`, 240)).toBe(`${preview}…`)
    expect(clipAtWord(`${topic}👨‍👩‍👧‍👦`, 80)).toBe(`${topic}…`)
  })
})
