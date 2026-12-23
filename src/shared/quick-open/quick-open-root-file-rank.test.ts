import { describe, expect, it } from 'vitest'
import {
  QuickOpenPathRanker,
  getPreparedQuickOpenFiles,
  rankQuickOpenFilesWithTotalCount
} from './quick-open-path-search'

function rank(query: string, paths: readonly string[]): { path: string; score: number }[] {
  return rankQuickOpenFilesWithTotalCount(query, getPreparedQuickOpenFiles(paths), 10).results
}

function rankStreamed(query: string, paths: readonly string[]): string[] {
  const ranker = new QuickOpenPathRanker(query, 10)
  for (const path of paths) {
    ranker.consider(path)
  }
  return ranker.result().paths
}

describe('quick open ranks a top-level file with its nested namesakes', () => {
  it.each([
    ['tsconfig', ['apps/web/tsconfig.json', 'packages/ui/tsconfig.json', 'tsconfig.json']],
    ['readme', ['docs/README.md', 'README.md']],
    ['makefile', ['tools/build/Makefile', 'Makefile']]
  ])('lists the top-level match first for %s', (query, paths) => {
    const root = paths.at(-1)
    expect(rank(query, paths)[0]?.path).toBe(root)
    expect(rankStreamed(query, paths)[0]).toBe(root)
  })

  it('does not score depth: a nested file that matches better still ranks above a root file', () => {
    // Nested exact name start vs a root name that only contains the query.
    const results = rank('config', ['tsconfig.json', 'src/config.ts'])
    expect(results.map((result) => result.path)).toEqual(['src/config.ts', 'tsconfig.json'])
    expect(results[0]!.score).toBeLessThan(results[1]!.score)
  })
})
