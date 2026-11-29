import { describe, expect, it } from 'vitest'
import { nameSearchMatches, prepareNameSearchQuery } from './name-search-match'

function matches(query: string, fields: string[]): boolean {
  const prepared = prepareNameSearchQuery(query)
  if (!prepared) {
    throw new Error(`query "${query}" did not prepare`)
  }
  return nameSearchMatches(prepared, fields)
}

describe('nameSearchMatches', () => {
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
    expect(matches(query, fields)).toBe(expected)
  })
})
