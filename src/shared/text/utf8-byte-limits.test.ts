import { describe, expect, it } from 'vitest'
import { clampUtf8TextPrefix, getUtf8ChunkEndIndex } from './utf8-byte-limits'

describe('clampUtf8TextPrefix', () => {
  it('does not split a surrogate pair when only part of an astral character fits', () => {
    expect(clampUtf8TextPrefix('😀', 3)).toBe('')
    expect(clampUtf8TextPrefix('a😀b', 4)).toBe('a')
    expect(clampUtf8TextPrefix('a😀b', 5)).toBe('a😀')
    expect(clampUtf8TextPrefix('aé中🚀', 9)).toBe('aé中')
  })
})

describe('getUtf8ChunkEndIndex', () => {
  it.each([
    { name: 'ASCII', text: 'abcdef', maxBytes: 3, endIndex: 3 },
    { name: 'multibyte characters', text: 'aé中z', maxBytes: 6, endIndex: 3 }
  ])('respects the byte budget for $name', ({ text, maxBytes, endIndex }) => {
    expect(getUtf8ChunkEndIndex(text, 0, maxBytes)).toBe(endIndex)
  })

  it('never splits valid surrogate pairs', () => {
    expect(getUtf8ChunkEndIndex('a😀b', 0, 4)).toBe(1)
    expect(getUtf8ChunkEndIndex('a😀b', 1, 4)).toBe(3)
  })

  it.each(['\ud800a', '\udc00a'])('counts a lone surrogate as three bytes', (text) => {
    expect(getUtf8ChunkEndIndex(text, 0, 3)).toBe(1)
  })

  it.each([0, -1])('consumes one code point when the %s-byte budget is exceeded', (maxBytes) => {
    expect(getUtf8ChunkEndIndex('😀a', 0, maxBytes)).toBe(2)
  })
})
