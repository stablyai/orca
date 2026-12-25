import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeTree } from '../../file-write/windows-transient-lock-removal'
import { doesLinkedWorktreeAdminMatchPath } from './git-worktree-admin'

let adminDir = ''

beforeEach(async () => {
  adminDir = await mkdtemp(join(tmpdir(), 'orca-worktree-admin-'))
  // macOS Git writes the realpath backlink even when the worktree was added through /tmp.
  await writeFile(join(adminDir, 'gitdir'), '/private/tmp/orca-alias/feature/.git\n')
})

afterEach(async () => {
  if (adminDir) {
    await removeTree(adminDir)
    adminDir = ''
  }
})

describe('doesLinkedWorktreeAdminMatchPath', () => {
  it('matches a /tmp spelling against a /private/tmp backlink on macOS only', async () => {
    const savedPath = '/tmp/orca-alias/feature'
    expect(
      await doesLinkedWorktreeAdminMatchPath(adminDir, savedPath, { platform: 'darwin' })
    ).toBe(true)
    expect(await doesLinkedWorktreeAdminMatchPath(adminDir, savedPath, { platform: 'linux' })).toBe(
      false
    )
  })
})
