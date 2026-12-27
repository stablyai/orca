import { describe, expect, it } from 'vitest'
import { normalizePaletteText } from './normalized-text'

describe('normalizePaletteText', () => {
  it('folds Turkish İ to a plain i and maps each letter back to its source range', () => {
    expect(normalizePaletteText('İstanbul').normalized).toBe('istanbul')
    const text = normalizePaletteText('BI\u0307LGI\u0307')
    expect(text.normalized).toBe('bilgi')
    expect(Array.from(text.starts ?? [])).toEqual([0, 1, 3, 4, 5])
    expect(Array.from(text.ends ?? [])).toEqual([1, 3, 4, 5, 7])
  })
})

describe('normalizePaletteText Greek final sigma', () => {
  it('folds final sigma so a prefix query matches a word that continues', () => {
    expect(normalizePaletteText('οδος').normalized).toBe('οδοσ')
    expect(normalizePaletteText('ΟΔΟΣ').normalized).toBe('οδοσ')
    expect(normalizePaletteText('οδοσ').normalized).toBe('οδοσ')
    expect(normalizePaletteText('Οδηγιες').normalized).toBe('οδηγιεσ')
  })
})
