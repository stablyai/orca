import { expect, it } from 'vitest'
import { parseQuickOpenQueryTarget } from './quick-open-query-target'

it('reads a 0 column as no column instead of discarding the location', () => {
  expect(parseQuickOpenQueryTarget('pkg/mod.py:1:0')).toEqual({ pathQuery: 'pkg/mod.py', line: 1 })
  expect(parseQuickOpenQueryTarget('/repo/pkg/mod.py:12:0')).toEqual({
    pathQuery: '/repo/pkg/mod.py',
    line: 12
  })
})
