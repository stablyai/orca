import { describe, expect, it } from 'vitest'
import { normalizePaletteText } from './normalized-text'
import { createPaletteQueryToken } from './palette-query'
import { segmentPaletteText } from './text-segments'

type TypoEligible = { text: string; codePointLength: number; isTypoCandidate: boolean }

function typoEligibility({ text, codePointLength, isTypoCandidate }: TypoEligible) {
  return [text, codePointLength, isTypoCandidate]
}

describe('segmentPaletteText with supplementary-plane letters', () => {
  it('keeps surrogate-pair letters inside components and words', () => {
    const { atoms, words } = segmentPaletteText(
      normalizePaletteText('\u{20BB7}-田 v\u{1D41A}\u{1D400}2')
    )
    expect(atoms[0].components.map((component) => component.text)).toEqual(['\u{20BB7}', '田'])
    expect(words.map((word) => word.text)).toEqual([
      '\u{20BB7}',
      '田',
      'v\u{1D41A}',
      '\u{1D400}',
      '2'
    ])
  })

  it('marks letter-only words and query tokens of at least four code points as typo candidates', () => {
    const expected: [string, number, boolean][] = [
      ['\u{20BB7}\u{20BB7}', 2, false],
      ['\u{20BB7}\u{20BB7}\u{20BB7}\u{20BB7}', 4, true],
      ['term', 4, true],
      ['2026', 4, false],
      ['ter', 3, false]
    ]
    const { words } = segmentPaletteText(
      normalizePaletteText(expected.map(([text]) => text).join(' '))
    )
    expect(words.map(typoEligibility)).toEqual(expected)
    const tokens = expected.map(([text]) => createPaletteQueryToken(text, 0))
    expect(tokens.map(typoEligibility)).toEqual(expected)
  })
})
