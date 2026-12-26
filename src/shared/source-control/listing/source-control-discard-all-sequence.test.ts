import { expect, it } from 'vitest'
import { StatusPorcelainParser } from '../../git/status/git-status-porcelain-parser'
import { getStageAllPaths } from './source-control-discard-all-sequence'

it('stages a deleted gitlink but leaves changes inside a submodule to its own repo', () => {
  const oid = '29dba023ecd0d1dd9d45f533805813bf50c4cb92'
  const parser = new StatusPorcelainParser()
  parser.update(
    `1 .D S... 160000 160000 000000 ${oid} ${oid} deps/lib\n` +
      `1 .M S.M. 160000 160000 160000 ${oid} ${oid} deps/other\n`,
    0
  )
  parser.finish()

  expect(getStageAllPaths(parser.entries, 'unstaged')).toEqual(['deps/lib'])
})
