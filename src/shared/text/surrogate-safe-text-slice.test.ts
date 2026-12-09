import { describe, expect, it } from 'vitest'
import {
  clipAtWord,
  codePointWidthAt,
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

  it('never splits ZWJ sequences, skin-tone modifiers, flags, or combining marks', () => {
    const family = '👨\u200d👩\u200d👧\u200d👦'
    const thumbs = '👍🏽'
    const flag = '🇺🇸'
    const accented = 'e\u0301'

    expect(sliceAtCodeUnitLimit(`a${family}b`, 4)).toBe('a')
    expect(sliceAtCodeUnitLimit(`a${family}b`, 1 + family.length)).toBe(`a${family}`)
    expect(sliceFromCodeUnitStart(`a${family}b`, 4)).toBe('b')
    expect(sliceTailAtCodeUnitLimit(`a${family}b`, 5)).toBe('b')

    expect(sliceAtCodeUnitLimit(`a${thumbs}b`, 3)).toBe('a')
    expect(sliceFromCodeUnitStart(`a${thumbs}b`, 3)).toBe('b')
    expect(sliceAtCodeUnitLimit(`a${flag}b`, 3)).toBe('a')
    expect(sliceFromCodeUnitStart(`a${flag}b`, 3)).toBe('b')
    expect(sliceAtCodeUnitLimit(`a${accented}b`, 2)).toBe('a')
    expect(sliceFromCodeUnitStart(`a${accented}b`, 2)).toBe('b')
  })

  it('finds a cluster deep inside a long non-ASCII line', () => {
    const family = '👨\u200d👩\u200d👧\u200d👦'
    const rule = '\u2500'.repeat(5000)
    const line = `${rule}${family}${rule}`

    expect(sliceAtCodeUnitLimit(line, 5004)).toBe(rule)
    expect(sliceFromCodeUnitStart(line, 5004)).toBe(rule)
    expect(sliceTailAtCodeUnitLimit(line, 5003)).toBe(rule)
    expect(sliceAtCodeUnitLimit(line, 2500)).toBe(rule.slice(0, 2500))
  })

  it('cuts inside an oversized cluster so a slice by limit still makes progress', () => {
    const stacked = `a${'\u0301'.repeat(40_000)}`

    expect(sliceAtCodeUnitLimit(stacked, 500)).toHaveLength(500)
    expect(sliceFromCodeUnitStart(stacked, 500)).toHaveLength(stacked.length - 500)
    expect(sliceAtCodeUnitLimit(`${stacked}🟢${stacked}`, stacked.length + 1)).toBe(stacked)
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
