import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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

it.each([
  ['what?.md', 'what\uF03F.md'],
  ['plain.md', 'plain.md']
])(
  'finds the conflicted %s on a WSL share where the index has no worktree mode',
  async (gitPath, shareName) => {
    const worktree = String.raw`\\wsl.localhost\Ubuntu\home\u\repo`
    lstat.mockImplementationOnce(async (filePath: string) => {
      if (filePath !== `${worktree}\\${shareName}`) {
        throw Object.assign(new Error('missing'), { code: 'ENOENT' })
      }
      return {}
    })

    expect(
      await unmergedEntryFromStages(worktree, gitPath, 'UD', ['100644', '100644'])
    ).toMatchObject({ status: 'modified' })
  }
)
