import { expect, it } from 'vitest'
import { prepareQuickOpenFiles, rankQuickOpenFiles } from './quick-open-path-search'
import { parseQuickOpenQueryTarget, preferListedQuickOpenTarget } from './quick-open-query-target'

it('reads a 0 column as no column instead of discarding the location', () => {
  expect(parseQuickOpenQueryTarget('pkg/mod.py:1:0')).toEqual({ pathQuery: 'pkg/mod.py', line: 1 })
  expect(parseQuickOpenQueryTarget('/repo/pkg/mod.py:12:0')).toEqual({
    pathQuery: '/repo/pkg/mod.py',
    line: 12
  })
})

it('reads a location followed by the colon compilers print before their message', () => {
  expect(parseQuickOpenQueryTarget('src/app.py:12:')).toEqual({ pathQuery: 'src/app.py', line: 12 })
  expect(parseQuickOpenQueryTarget('main.go:12:5:')).toEqual({
    pathQuery: 'main.go',
    line: 12,
    column: 5
  })
})

it('ranks a listed file named exactly like the query first instead of reading a location from it', () => {
  const files = [
    ...Array.from({ length: 8 }, (_, index) => `pkg${index}/src/app.py`),
    'src/app.py',
    'src/app.py:12',
    'src/app.py:12:'
  ]
  for (const query of ['src/app.py:12:', 'src/app.py:12']) {
    const target = preferListedQuickOpenTarget(query, parseQuickOpenQueryTarget(query), files)
    expect(target).toEqual({ pathQuery: query })
    expect(rankQuickOpenFiles(target.pathQuery, prepareQuickOpenFiles(files), 8)[0]?.path).toBe(
      query
    )
  }
  expect(
    preferListedQuickOpenTarget('src/app.py:3:', parseQuickOpenQueryTarget('src/app.py:3:'), files)
  ).toEqual({ pathQuery: 'src/app.py', line: 3 })
})
