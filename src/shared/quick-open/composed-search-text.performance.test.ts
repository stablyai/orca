// PR #71330: a sigma query must not retry ASCII names, which cannot hold the σ it needs.
import { expect, it } from 'vitest'
import { matchComposedSearchText, toComposedSearchQuery } from './composed-search-text'

it.each(['\u03c2', 'ΚΑ\u03a3'])('ranks each ASCII name once for the sigma query %s', (query) => {
  let ranks = 0
  const rank = (text: string, needle: string): number | null => {
    ranks += 1
    return text.includes(needle) ? 0 : null
  }
  const composedQuery = toComposedSearchQuery(query)
  for (let index = 0; index < 1_000; index++) {
    expect(matchComposedSearchText(`host-${index}.example.internal`, composedQuery, rank)).toBe(
      null
    )
  }
  expect(ranks).toBe(1_000)
})
