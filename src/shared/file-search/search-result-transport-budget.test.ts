import { expect, it } from 'vitest'
import { limitSearchResultToContentBudget } from './search-result-transport-budget'

it('retains complete matches from an oversized first file and counts escaped UTF-8 bytes', () => {
  const matches = [1, 3, 5].map((column) => ({
    line: 1,
    column,
    matchLength: 1,
    lineContent: '\u0001界'.repeat(20)
  }))
  const file = { filePath: 'a', relativePath: 'a', matches, matchCount: 3 }
  const result = limitSearchResultToContentBudget(
    { files: [file], totalMatches: 3, truncated: false },
    600
  )
  expect(result).toEqual({
    files: [{ ...file, matches: [matches[0], matches[1]], matchCount: 2 }],
    totalMatches: 2,
    truncated: true
  })
  expect(Buffer.byteLength(JSON.stringify(result))).toBe(578)
})
