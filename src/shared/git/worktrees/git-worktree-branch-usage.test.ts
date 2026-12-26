import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeTree } from '../../file-write/windows-transient-lock-removal'
import { probeBranchUsageFromWorktreeAdmin } from './git-worktree-branch-usage'

const execFileAsync = promisify(execFile)

let scratchDir = ''
let repoPath = ''

async function git(args: string[], cwd: string = repoPath): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: { ...process.env, GIT_DEFAULT_REF_FORMAT: 'files' }
  })
  return stdout.trim()
}

beforeEach(async () => {
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-branch-usage-')))
  repoPath = join(scratchDir, 'repo')
  await mkdir(repoPath, { recursive: true })
  await git(['init', '-q'])
  await git(['config', 'user.email', 'usage@example.invalid'])
  await git(['config', 'user.name', 'Usage Test'])
  await git(['config', 'gc.auto', '0'])
  await git(['commit', '--allow-empty', '-qm', 'seed'])
  await git(['branch', '-M', 'main'])
})

afterEach(async () => {
  await removeTree(scratchDir)
})

describe('probeBranchUsageFromWorktreeAdmin against real Git', () => {
  it('returns free for an unattached branch beside detached, other-branch, and malformed worktrees', async () => {
    await git(['branch', 'unused'])
    await git(['worktree', 'add', '-q', '--detach', join(scratchDir, 'wt-detached')])
    await git(['worktree', 'add', '-q', join(scratchDir, 'wt-other'), '-b', 'other'])
    await mkdir(join(repoPath, '.git', 'worktrees', 'malformed', 'gitdir'), { recursive: true })

    await expect(probeBranchUsageFromWorktreeAdmin(repoPath, 'unused')).resolves.toEqual({
      status: 'free'
    })
  })

  it('falls back when a branch is checked out directly or via a symref alias in either direction', async () => {
    await git(['branch', 'target'])
    await git(['symbolic-ref', 'refs/heads/alias', 'refs/heads/target'])
    await git(['worktree', 'add', '-q', join(scratchDir, 'wt-alias'), 'alias'])

    // Reverse alias: wt HEAD points to alias -> target while deleting target.
    await expect(probeBranchUsageFromWorktreeAdmin(repoPath, 'target')).resolves.toMatchObject({
      status: 'fallback',
      watchedBranches: ['target']
    })
    // Forward alias: deleting alias must also watch target so fallback catches Git's resolved branch.
    await expect(probeBranchUsageFromWorktreeAdmin(repoPath, 'alias')).resolves.toMatchObject({
      status: 'fallback',
      watchedBranches: ['alias', 'target']
    })
    // Direct main checkout.
    await expect(probeBranchUsageFromWorktreeAdmin(repoPath, 'main')).resolves.toMatchObject({
      status: 'fallback',
      watchedBranches: ['main']
    })
  })

  it('fails closed as in-use when the target branch is a symref that leaves refs/heads/', async () => {
    await git(['symbolic-ref', 'refs/heads/odd-alias', 'refs/tags/v1'])

    await expect(probeBranchUsageFromWorktreeAdmin(repoPath, 'odd-alias')).resolves.toEqual({
      status: 'in-use'
    })
  })

  it('falls back for rebase-merge, rebase-apply, update-refs, and BISECT_START reservations', async () => {
    await git(['branch', 'reserved'])
    const wtDir = join(scratchDir, 'wt-op')
    await git(['worktree', 'add', '-q', '--detach', wtDir])
    const adminDir = join(repoPath, '.git', 'worktrees', 'wt-op')
    const head = await git(['rev-parse', 'HEAD'])
    await expect(probeBranchUsageFromWorktreeAdmin(repoPath, 'reserved')).resolves.toEqual({
      status: 'free'
    })

    await mkdir(join(adminDir, 'rebase-merge'), { recursive: true })
    await writeFile(join(adminDir, 'rebase-merge', 'head-name'), 'refs/heads/reserved\n')
    await expect(probeBranchUsageFromWorktreeAdmin(repoPath, 'reserved')).resolves.toMatchObject({
      status: 'fallback'
    })
    await unlink(join(adminDir, 'rebase-merge', 'head-name'))

    await git(['branch', 'unrelated'])
    await writeFile(
      join(adminDir, 'rebase-merge', 'update-refs'),
      `refs/heads/reserved\n${head}\n${head}\n`
    )
    await expect(probeBranchUsageFromWorktreeAdmin(repoPath, 'unrelated')).resolves.toEqual({
      status: 'free'
    })
    await expect(probeBranchUsageFromWorktreeAdmin(repoPath, 'reserved')).resolves.toMatchObject({
      status: 'fallback'
    })
    await removeTree(join(adminDir, 'rebase-merge'))

    await mkdir(join(adminDir, 'rebase-apply'), { recursive: true })
    await writeFile(join(adminDir, 'rebase-apply', 'head-name'), 'refs/heads/reserved\n')
    await expect(probeBranchUsageFromWorktreeAdmin(repoPath, 'reserved')).resolves.toMatchObject({
      status: 'fallback'
    })
    await removeTree(join(adminDir, 'rebase-apply'))

    await writeFile(join(adminDir, 'BISECT_START'), 'reserved\n')
    await expect(probeBranchUsageFromWorktreeAdmin(repoPath, 'reserved')).resolves.toMatchObject({
      status: 'fallback'
    })
  })

  it('falls back on reftable marker or unresolved .invalid HEAD placeholder', async () => {
    await git(['branch', 'unused'])
    await expect(probeBranchUsageFromWorktreeAdmin(repoPath, 'unused')).resolves.toEqual({
      status: 'free'
    })
    const reftableDir = join(repoPath, '.git', 'reftable')
    await mkdir(reftableDir)
    await expect(probeBranchUsageFromWorktreeAdmin(repoPath, 'unused')).resolves.toMatchObject({
      status: 'fallback'
    })
    await removeTree(reftableDir)

    const wtDir = join(scratchDir, 'wt-invalid')
    await git(['worktree', 'add', '-q', '--detach', wtDir])
    await writeFile(
      join(repoPath, '.git', 'worktrees', 'wt-invalid', 'HEAD'),
      'ref: refs/heads/.invalid\n'
    )
    await expect(probeBranchUsageFromWorktreeAdmin(repoPath, 'unused')).resolves.toMatchObject({
      status: 'fallback'
    })
  })

  it.skipIf(process.platform === 'win32')(
    'falls back when a symlinked HEAD names the branch or worktrees/ contains a symlink',
    async () => {
      await git(['branch', 'sym-branch'])
      const wtDir = join(scratchDir, 'wt-sym')
      await git(['worktree', 'add', '-q', '--detach', wtDir])
      const adminDir = join(repoPath, '.git', 'worktrees', 'wt-sym')
      await expect(probeBranchUsageFromWorktreeAdmin(repoPath, 'sym-branch')).resolves.toEqual({
        status: 'free'
      })

      await unlink(join(adminDir, 'HEAD'))
      await symlink('refs/heads/sym-branch', join(adminDir, 'HEAD'))
      await expect(
        probeBranchUsageFromWorktreeAdmin(repoPath, 'sym-branch')
      ).resolves.toMatchObject({
        status: 'fallback'
      })

      await unlink(join(adminDir, 'HEAD'))
      await writeFile(join(adminDir, 'HEAD'), `${await git(['rev-parse', 'HEAD'])}\n`)
      const externalAdmin = join(scratchDir, 'external-admin')
      await mkdir(externalAdmin)
      await symlink(externalAdmin, join(repoPath, '.git', 'worktrees', 'linked-admin'))
      await expect(
        probeBranchUsageFromWorktreeAdmin(repoPath, 'sym-branch')
      ).resolves.toMatchObject({
        status: 'fallback'
      })
    }
  )

  it('falls back when a worktree HEAD contains invalid UTF-8 bytes', async () => {
    await git(['branch', 'target'])
    const wtDir = join(scratchDir, 'wt-bad-utf8')
    await git(['worktree', 'add', '-q', '--detach', wtDir])
    await expect(probeBranchUsageFromWorktreeAdmin(repoPath, 'target')).resolves.toEqual({
      status: 'free'
    })

    await writeFile(
      join(repoPath, '.git', 'worktrees', 'wt-bad-utf8', 'HEAD'),
      Buffer.concat([Buffer.from('ref: refs/heads/bad'), Buffer.from([0xff, 0x0a])])
    )
    await expect(probeBranchUsageFromWorktreeAdmin(repoPath, 'target')).resolves.toMatchObject({
      status: 'fallback'
    })
  })

  it.runIf(process.platform === 'linux')(
    'falls back when a linked worktree admin directory has a non-UTF-8 name',
    async () => {
      await git(['branch', 'target'])
      const wtDir = join(scratchDir, 'wt-raw-name')
      await git(['worktree', 'add', '-q', '--detach', wtDir])
      await expect(probeBranchUsageFromWorktreeAdmin(repoPath, 'target')).resolves.toEqual({
        status: 'free'
      })

      const rawAdminDir = Buffer.concat([
        Buffer.from(join(repoPath, '.git', 'worktrees', 'bad-')),
        Buffer.from([0xff])
      ])
      await mkdir(rawAdminDir)
      await writeFile(
        Buffer.concat([rawAdminDir, Buffer.from('/HEAD')]),
        'ref: refs/heads/target\n'
      )
      await expect(probeBranchUsageFromWorktreeAdmin(repoPath, 'target')).resolves.toMatchObject({
        status: 'fallback'
      })
    }
  )
})
