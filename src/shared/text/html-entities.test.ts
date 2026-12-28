import { describe, expect, it } from 'vitest'
import { decodeHtmlEntities } from './html-entities'

describe('decodeHtmlEntities', () => {
  it('decodes HTML4 named references with accents, symbols and digits', () => {
    expect(decodeHtmlEntities('Caf&eacute; &Eacute; &spades; m&sup2; &frac12;')).toBe(
      'Café É ♠ m² ½'
    )
  })
})
