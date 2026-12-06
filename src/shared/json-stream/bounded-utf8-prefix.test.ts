import { describe, expect, it } from 'vitest'
import { boundedUtf8Prefix } from './bounded-utf8-prefix'

describe('boundedUtf8Prefix', () => {
  it('returns the full string when it already fits within maxBytes', () => {
    expect(boundedUtf8Prefix('hello', 5)).toBe('hello')
    expect(boundedUtf8Prefix('😀', 4)).toBe('😀')
    expect(boundedUtf8Prefix('abc', Number.POSITIVE_INFINITY)).toBe('abc')
  })

  it('returns an empty string for empty input or non-positive/NaN budgets', () => {
    expect(boundedUtf8Prefix('', 10)).toBe('')
    expect(boundedUtf8Prefix('abc', 0)).toBe('')
    expect(boundedUtf8Prefix('abc', -1)).toBe('')
    expect(boundedUtf8Prefix('abc', Number.NaN)).toBe('')
  })

  it('does not split a surrogate pair when 3 bytes fit but the 4-byte character does not', () => {
    expect(boundedUtf8Prefix('😀', 3)).toBe('')
    expect(boundedUtf8Prefix('a😀b', 4)).toBe('a')
    expect(boundedUtf8Prefix('a😀b', 5)).toBe('a😀')
    expect(boundedUtf8Prefix('aé中🚀', 9)).toBe('aé中')
    expect(boundedUtf8Prefix('😀🚀', 7)).toBe('😀')
  })

  it('respects UTF-8 byte boundaries for multi-byte BMP characters and fractional budgets', () => {
    expect(boundedUtf8Prefix('你好世界', 2)).toBe('')
    expect(boundedUtf8Prefix('你好世界', 5)).toBe('你')
    expect(boundedUtf8Prefix('你好世界', 6)).toBe('你好')
    expect(boundedUtf8Prefix('abcde', 3.9)).toBe('abc')
  })

  it('preserves an existing unpaired high surrogate when no surrogate pair is split', () => {
    expect(boundedUtf8Prefix('a\uD83Db', 4)).toBe('a\uD83D')
  })
})
