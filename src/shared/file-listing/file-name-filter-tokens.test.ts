import { describe, expect, it } from 'vitest'
import {
  createFileNameFilterMatcher,
  prepareFileNameFilterPaths,
  splitFileNameFilterTokens
} from './file-name-filter-tokens'

describe('fileNameFilter', () => {
  it('matches a Greek name whose capital sigma precedes the extension, typed with a final sigma', () => {
    // Σ lowercases to final ς only at the end of a word, so the stem query folds to ς while
    // the path folds to σ; both sides must fold to σ to agree.
    const paths = ['docs/ΟΔΗΓΙΕΣ.md', 'src/notes.md']
    const candidates = prepareFileNameFilterPaths(paths)
    for (const query of ['ΟΔΗΓΙΕΣ', 'οδηγιες']) {
      const matcher = createFileNameFilterMatcher(splitFileNameFilterTokens(query))
      expect(matcher.matches(candidates[0].lowerPath, candidates[0].composedPath), query).toBe(true)
      expect(matcher.matches(candidates[1].lowerPath, candidates[1].composedPath), query).toBe(
        false
      )
    }
  })
})
