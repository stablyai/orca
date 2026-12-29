import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as fs from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import { getConflictResolutions } from '../../source-control/listing/source-control-entry-actions'
import {
  parseUnmergedStageRecord,
  unmergedEntryFromStages,
  unmergedXyFromStages
} from './git-status-conflict-entries'

const { lstat } = vi.hoisted(() => ({ lstat: vi.fn() }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>()
  lstat.mockImplementation(actual.lstat)
  return { ...actual, lstat }
})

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
