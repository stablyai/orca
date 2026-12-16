import { describe, expect, it } from 'vitest'
import { includesComposedSearchText, toComposedSearchQuery } from './composed-search-text'

describe('includesComposedSearchText', () => {
  it('matches a Greek sigma in either form across case and composition', () => {
    const cases: [text: string, query: string][] = [
      // A caps-typed prefix lowercases its last Σ to ς; only the query fold matches the σ in the name.
      ['Κασσάνδρα', 'ΚΑΣ'],
      // A word-final Σ lowercases to ς in the name; only the candidate fold matches a typed σ.
      ['ΟΔΗΓΙΕΣ', 'οδηγιεσ'],
      // A decomposed (NFD) name needs NFC and the candidate fold together.
      ['Οδηγίες'.normalize('NFD'), 'οδηγίεσ']
    ]
    for (const [text, query] of cases) {
      expect(
        includesComposedSearchText(text.toLowerCase(), toComposedSearchQuery(query)),
        query
      ).toBe(true)
    }
  })
})
