import { describe, expect, it } from 'vitest'
import { normalizePaletteText } from './normalized-text'

describe('normalizePaletteText', () => {
  it('composes decomposed Hangul syllables and maps each back to its source range', () => {
    const text = normalizePaletteText('회의록'.normalize('NFD'))
    expect(text.normalized).toBe('회의록')
    expect(Array.from(text.starts ?? [])).toEqual([0, 2, 4])
    expect(Array.from(text.ends ?? [])).toEqual([2, 4, 7])
  })
})
