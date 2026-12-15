import { describe, expect, it } from 'vitest'
import { foldLatinAccents } from './latin-accent-folding'

describe('foldLatinAccents', () => {
  it.each([
    ['Ærøskøbing ŒUVRE ẞ Þór', 'AEroskobing OEUVRE SS THor'],
    ['ﬁx ﬂow', 'fix flow'],
    ['ＡＢＣ', 'ABC'],
    ['UI／UX ＼', 'UI／UX ＼'],
    ['Исправить 日本語', 'Исправить 日本語'],
    ['Cafe\u0301 и\u0306', 'Cafe и\u0306']
  ])('%s -> %s', (input, folded) => {
    expect(foldLatinAccents(input)).toBe(folded)
  })

  it('drops a long mixed run of combining marks without quadratic NFKD reordering', () => {
    expect(foldLatinAccents(`e${'\u0323\u0301'.repeat(100_000)}x`)).toBe('ex')
  })
})
