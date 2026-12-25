import { describe, expect, it } from 'vitest'
import {
  clipAtWord,
  codePointWidthAt,
  collapsedPrefix,
  sliceAtCodeUnitLimit,
  sliceAtGraphemeCodeUnitLimit,
  sliceFromCodeUnitStart,
  sliceTailAtCodeUnitLimit
} from './surrogate-safe-text-slice'

const LONE_SURROGATE = /[\uD800-\uDFFF]/u

describe('surrogate-safe slices', () => {
  it('measures the code point at an index, treating a lone surrogate as one unit', () => {
    const text = 'a\u{1D41A}\uD835'
    expect([0, 1, 2, 3].map((index) => codePointWidthAt(text, index))).toEqual([1, 2, 1, 1])
  })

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

  it('falls back to a surrogate-safe cut when the first grapheme cluster exceeds the limit', () => {
    expect(sliceAtGraphemeCodeUnitLimit(`e${'\u0301'.repeat(10)}b`, 4)).toBe('e\u0301\u0301\u0301')
    expect(sliceAtGraphemeCodeUnitLimit('👨‍👩‍👧‍👦b', 3)).toBe('👨\u200d')
  })
})

describe('collapsedPrefix', () => {
  it('never strands half a surrogate pair when the long-input path stops at the limit', () => {
    // Longer than SHORT_CLIP_INPUT so the incremental path runs, with an astral char across the cut.
    const plain = `${'a'.repeat(10)}\u{1F600}${'b'.repeat(200)}`
    const spaced = `${'c'.repeat(8)}   \u{1F600}${'d'.repeat(200)}`
    for (const value of [plain, spaced]) {
      for (let limit = 1; limit <= 14; limit += 1) {
        const collapsed = collapsedPrefix(value, limit)
        expect(LONE_SURROGATE.test(collapsed)).toBe(false)
        expect(collapsed.length).toBeLessThanOrEqual(limit + 2)
        // Callers read `length > limit` as "there is more text", so a stop must keep saying so.
        expect(collapsed.length).toBeGreaterThan(limit)
      }
    }
    expect(collapsedPrefix(plain, 10)).toBe(`${'a'.repeat(10)}\u{1F600}`)
  })
})

describe('clipAtWord', () => {
  it('keeps text that fits, on one line', () => {
    expect(clipAtWord('  close  finished\nbot chats ', 80)).toBe('close finished bot chats')
  })

  it('cuts at the last word that fits, with an ellipsis within the limit', () => {
    const text = 'D1: close bot chats whose work is all done/canceled (item 1077)'
    const clipped = clipAtWord(text, 40)
    expect(clipped).toBe('D1: close bot chats whose work is all…')
    expect(clipped.length).toBeLessThanOrEqual(40)
  })

  it('drops punctuation left before the ellipsis', () => {
    expect(clipAtWord('Urgent M4Air RAM: release your completed workers', 18)).toBe(
      'Urgent M4Air RAM…'
    )
  })

  it('cuts inside one long word rather than leaving almost nothing', () => {
    expect(clipAtWord('a supercalifragilisticexpialidocious', 12)).toBe('a supercali…')
  })

  it('never splits an emoji', () => {
    const clipped = clipAtWord('abcdefghi😀xyz', 11)
    expect(clipped).toBe('abcdefghi…')
  })
})
