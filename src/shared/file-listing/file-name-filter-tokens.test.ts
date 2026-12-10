import { describe, expect, it } from 'vitest'
import {
  createFileNameFilterMatcher,
  prepareFileNameFilterPaths,
  splitFileNameFilterTokens
} from './file-name-filter-tokens'

describe('Explorer name matching', () => {
  it('matches composed and decomposed names without changing either result path', () => {
    const nfd = '회의/café.md'.normalize('NFD')
    const nfc = '회의/café.md'
    const paths = [nfd, nfc, '회의/cafe.md', '노트/café.md']
    const candidates = prepareFileNameFilterPaths(paths)

    for (const query of ['회의 café', '회의 café'.normalize('NFD')]) {
      const { matches } = createFileNameFilterMatcher(splitFileNameFilterTokens(query))
      expect(paths.filter((path) => matches(path.toLowerCase()))).toEqual([nfd, nfc])
      expect(
        candidates
          .filter((path) => matches(path.lowerPath, path.composedPath))
          .map(({ path }) => path)
      ).toEqual([nfd, nfc])
    }

    const { matches: matchesAscii } = createFileNameFilterMatcher(splitFileNameFilterTokens('cafe'))
    expect(paths.filter((path) => matchesAscii(path.toLowerCase()))).toEqual([nfd, '회의/cafe.md'])
  })
})
