import { describe, expect, it } from 'vitest'
import {
  filterByNameSearch,
  nameSearchMatches,
  prepareNameSearchQuery,
  WORKSPACE_NAME_SEARCH_PAIRS
} from './name-search-match'

function search(query: string, rows: string[][]): string[][] {
  const prepared = prepareNameSearchQuery(query)
  if (!prepared) {
    throw new Error(`query "${query}" did not prepare`)
  }
  return filterByNameSearch(rows, prepared, (fields) => fields)
}

describe('filterByNameSearch', () => {
  it.each([
    ['labcluster', ['lab cluster'], true],
    ['labcluster', ['lab-cluster'], true],
    ['lab cluster', ['lab_cluster'], true],
    ['labclustr', ['lab cluster'], true],
    ['billing main', ['billing api', 'main'], true],
    ['testcluater', ['TestLab Cluster'], true],
    ['testcluster', ['TestLab Cluster'], true],
    ['tlcluster', ['TestLab Cluster'], true],
    ['wptestlab', ['wp blog', 'main', 'TestLab Cluster'], true],
    ['cluatertest', ['TestLab Cluster'], false],
    ['zzz', ['TestLab Cluster'], false],
    ['labcluster', ['billing api'], false],
    ['lab', ['billing api'], false],
    ['lab cluster '.repeat(200), ['lab cluster'], false],
    [Array.from({ length: 20 }, (_, i) => `w${i}`).join(' '), ['lab cluster'], false]
  ])('%s in %j -> %s', (query, fields, expected) => {
    expect(search(query, [fields]).length > 0).toBe(expected)
  })

  it('tries typos only when no row matches exactly, as the desktop palette does', () => {
    expect(search('labcluster', [['lab cluster'], ['lab closter']])).toEqual([['lab cluster']])
    expect(search('labclustr', [['lab cluster'], ['billing api']])).toEqual([['lab cluster']])
  })

  it('matches a short repo/name or repo/branch search across a workspace row, as desktop does', () => {
    const row = ['auth', 'feature/login', 'ui']
    for (const query of ['ui/a', 'ui/feat']) {
      expect(
        nameSearchMatches(prepareNameSearchQuery(query)!, row, WORKSPACE_NAME_SEARCH_PAIRS)
      ).toBe(true)
    }
    expect(
      nameSearchMatches(prepareNameSearchQuery('ui/zz')!, row, WORKSPACE_NAME_SEARCH_PAIRS)
    ).toBe(false)
  })
})
