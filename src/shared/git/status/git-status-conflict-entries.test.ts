import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { getConflictResolutions } from '../../source-control/listing/source-control-entry-actions'
import {
  parseUnmergedStageRecord,
  unmergedEntryFromStages,
  unmergedXyFromStages
} from './git-status-conflict-entries'

it('maps ls-files stage sets to the porcelain v2 unmerged key', () => {
  const keys = [[1], [2], [1, 2], [3], [1, 3], [2, 3], [1, 2, 3]].map(unmergedXyFromStages)

  expect(keys).toEqual(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])
})

it('reads one ls-files -u record and skips malformed ones', () => {
  expect(parseUnmergedStageRecord(`160000 ${'a'.repeat(40)} 3\tdir/both modified`)).toEqual({
    path: 'dir/both modified',
    mode: '160000',
    stage: 3
  })
  expect(parseUnmergedStageRecord(`100644 ${'a'.repeat(40)} 0\tmerged`)).toBeNull()
  expect(parseUnmergedStageRecord('no tab')).toBeNull()
  expect(parseUnmergedStageRecord('')).toBeNull()
})

it.skipIf(process.platform === 'win32')(
  'keeps a dangling symlink conflict present when the stages carry no worktree mode',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-conflict-entry-'))
    try {
      symlinkSync('missing-target', join(dir, 'link'))
      const stageModes = ['120000', '120000']
      const link = await unmergedEntryFromStages(dir, 'link', 'UD', stageModes)
      const gone = await unmergedEntryFromStages(dir, 'gone', 'UD', stageModes)

      expect(link).toMatchObject({ status: 'modified', conflictKind: 'deleted_by_them' })
      expect(link && getConflictResolutions(link)).toEqual(['keep_file', 'keep_deletion'])
      expect(gone).toMatchObject({ status: 'deleted', conflictKind: 'deleted_by_them' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
)

const STAGE_MODES = ['100644', '100644', '100644']

it.each([
  { xy: 'UU', kind: 'both_modified' },
  { xy: 'AA', kind: 'both_added' }
])('probes the worktree for a $kind conflict read from the index alone', async ({ xy, kind }) => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-conflict-entry-'))
  try {
    writeFileSync(join(dir, 'here.txt'), 'content\n')
    const here = await unmergedEntryFromStages(dir, 'here.txt', xy, STAGE_MODES)
    const gone = await unmergedEntryFromStages(dir, 'gone.txt', xy, STAGE_MODES)

    expect(here).toMatchObject({ conflictKind: kind, status: 'modified' })
    expect(gone).toMatchObject({ conflictKind: kind, status: 'deleted' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
