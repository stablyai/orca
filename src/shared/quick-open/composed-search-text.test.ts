import { describe, expect, it } from 'vitest'
import { includesComposedSearchText, toComposedSearchQuery } from './composed-search-text'

describe('includesComposedSearchText', () => {
  it('matches a Greek sigma in either form across case and composition', () => {
    const cases: [text: string, query: string][] = [
      // A caps-typed prefix lowercases its last Σ to ς; only the query fold matches the σ in the name.
      ['Κα\u03c3\u03c3άνδρα', 'ΚΑ\u03a3'],
      // A word-final Σ lowercases to ς in the name; only the candidate fold matches a typed σ.
      ['ΟΔΗΓΙΕ\u03a3', 'οδηγιε\u03c3'],
      // A decomposed (NFD) name needs NFC and the candidate fold together.
      ['Οδηγίε\u03c2'.normalize('NFD'), 'οδηγίε\u03c3']
    ]
    for (const [text, query] of cases) {
      expect(
        includesComposedSearchText(text.toLowerCase(), toComposedSearchQuery(query)),
        query
      ).toBe(true)
    }
  })
})
