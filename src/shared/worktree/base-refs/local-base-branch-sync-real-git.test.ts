import { execFile, execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseWorktreeList } from '../../git/worktrees/git-worktree-porcelain-parser'
import { inspectLocalBaseBranch, type LocalBaseBranchGit } from './local-base-branch-fast-forward'
import {
  isBackupBranchFor,
  syncLocalBaseBranchToRemote,
  undoLocalBaseBranchSync
} from './local-base-branch-sync'

const tempRoots: string[] = []

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

type Fixture = {
  repoPath: string
  env: NodeJS.ProcessEnv
  localOid: string
  remoteOid: string
  git: (args: string[], cwd?: string) => string
}

// `main` has two commits origin/main lacks and is checked out nowhere: HEAD is on `develop`.
async function createDivergedRepo(): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), 'orca-local-base-sync-'))
  tempRoots.push(root)
  await writeFile(join(root, 'empty-gitconfig'), '')
  // Why: keep the user's global/system config (hooksPath, signing) out of these repos.
  const env = {
    ...process.env,
    HOME: root,
    USERPROFILE: root,
    XDG_CONFIG_HOME: root,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(root, 'empty-gitconfig')
  }
  const repoPath = join(root, 'repo')
  const git = (args: string[], cwd = repoPath) =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim()
  git(['init', '--quiet', repoPath], root)
  git(['symbolic-ref', 'HEAD', 'refs/heads/main'])
  git(['config', 'user.email', 'test@example.com'])
  git(['config', 'user.name', 'Test User'])
  git(['config', 'commit.gpgsign', 'false'])
  await writeFile(join(repoPath, 'version.txt'), 'one\n')
  git(['add', 'version.txt'])
  git(['commit', '--quiet', '-m', 'one'])
  const base = git(['rev-parse', 'HEAD'])
  git(['commit', '--quiet', '--allow-empty', '-m', 'local a'])
  git(['commit', '--quiet', '--allow-empty', '-m', 'local b'])
  const localOid = git(['rev-parse', 'HEAD'])
  git(['checkout', '--quiet', '-b', 'develop', base])
  const tree = git(['rev-parse', `${base}^{tree}`])
  const remoteOid = git(['commit-tree', tree, '-p', base, '-m', 'upstream'])
  git(['update-ref', 'refs/remotes/origin/main', remoteOid])
  return { repoPath, env, localOid, remoteOid, git }
}

function realGit(fixture: Fixture): LocalBaseBranchGit {
  const exec = (args: string[], cwd: string) =>
    new Promise<{ stdout: string }>((resolve, reject) => {
      execFile('git', args, { cwd, env: fixture.env, encoding: 'utf8' }, (error, stdout, stderr) =>
        error ? reject(Object.assign(error, { stdout, stderr })) : resolve({ stdout })
      )
    })
  const ownerOf = async (repoPath: string, fullRef: string) =>
    parseWorktreeList((await exec(['worktree', 'list', '--porcelain'], repoPath)).stdout).find(
      (wt) => wt.branch === fullRef
    )?.path
  return {
    exec,
    readBranchUse: async (repoPath, fullRef) => ({
      reserved: false,
      ownerPath: await ownerOf(repoPath, fullRef)
    }),
    updateRefUnlessInUse: async (repoPath, fullRef, args) => {
      if (await ownerOf(repoPath, fullRef)) {
        return false
      }
      await exec(args, repoPath)
      return true
    }
  }
}

const request = (fixture: Fixture) => ({
  localBranch: 'main',
  localOid: fixture.localOid,
  remoteOid: fixture.remoteOid
})

const refExists = (fixture: Fixture, ref: string): boolean => {
  try {
    fixture.git(['show-ref', '--verify', '--quiet', ref])
    return true
  } catch {
    return false
  }
}

describe('local-only commit count from the inspection', () => {
  it('reports how many commits only the local branch has', async () => {
    const fixture = await createDivergedRepo()
    const inspection = await inspectLocalBaseBranch(realGit(fixture), {
      repoPath: fixture.repoPath,
      fullRef: 'refs/heads/main',
      remoteTrackingRef: 'refs/remotes/origin/main'
    })
    expect(inspection).toEqual({
      status: 'skipped_not_fast_forward',
      localOnly: { commits: 2, localOid: fixture.localOid, remoteOid: fixture.remoteOid }
    })
  })
})

describe('syncLocalBaseBranchToRemote against real Git', () => {
  it('saves the local tip on a backup branch and moves the branch, touching no files', async () => {
    const fixture = await createDivergedRepo()
    await writeFile(join(fixture.repoPath, 'version.txt'), 'my edit\n')

    const result = await syncLocalBaseBranchToRemote(
      realGit(fixture),
      fixture.repoPath,
      request(fixture)
    )

    expect(result).toEqual({ ok: true, backupBranch: 'main-backup' })
    expect(fixture.git(['rev-parse', 'main'])).toBe(fixture.remoteOid)
    expect(fixture.git(['rev-parse', 'main-backup'])).toBe(fixture.localOid)
    expect(fixture.git(['symbolic-ref', 'HEAD'])).toBe('refs/heads/develop')
    expect(await readFile(join(fixture.repoPath, 'version.txt'), 'utf8')).toBe('my edit\n')
  })

  it('picks the next free backup name when earlier ones are taken', async () => {
    const fixture = await createDivergedRepo()
    fixture.git(['branch', 'main-backup', fixture.remoteOid])
    fixture.git(['branch', 'main-backup-2/nested', fixture.remoteOid])

    const result = await syncLocalBaseBranchToRemote(
      realGit(fixture),
      fixture.repoPath,
      request(fixture)
    )

    expect(result).toEqual({ ok: true, backupBranch: 'main-backup-3' })
    expect(fixture.git(['rev-parse', 'main-backup'])).toBe(fixture.remoteOid)
    expect(fixture.git(['rev-parse', 'main-backup-3'])).toBe(fixture.localOid)
  })

  it('refuses when the branch moved after the card was shown', async () => {
    const fixture = await createDivergedRepo()
    const tree = fixture.git(['rev-parse', `${fixture.localOid}^{tree}`])
    const newer = fixture.git(['commit-tree', tree, '-p', fixture.localOid, '-m', 'newer'])
    fixture.git(['update-ref', 'refs/heads/main', newer])

    const result = await syncLocalBaseBranchToRemote(
      realGit(fixture),
      fixture.repoPath,
      request(fixture)
    )

    expect(result).toEqual({ ok: false, reason: 'changed' })
    expect(fixture.git(['rev-parse', 'main'])).toBe(newer)
    expect(refExists(fixture, 'refs/heads/main-backup')).toBe(false)
  })

  it('refuses when the branch was checked out after the card was shown', async () => {
    const fixture = await createDivergedRepo()
    fixture.git(['checkout', '--quiet', 'main'])

    const result = await syncLocalBaseBranchToRemote(
      realGit(fixture),
      fixture.repoPath,
      request(fixture)
    )

    expect(result).toEqual({ ok: false, reason: 'checked_out' })
    expect(fixture.git(['rev-parse', 'main'])).toBe(fixture.localOid)
    expect(refExists(fixture, 'refs/heads/main-backup')).toBe(false)
  })

  it('removes the backup when a checkout claims the branch between the check and the write', async () => {
    const fixture = await createDivergedRepo()
    const git = realGit(fixture)
    const racing: LocalBaseBranchGit = {
      ...git,
      updateRefUnlessInUse: async (repoPath, fullRef, args) => {
        fixture.git(['checkout', '--quiet', 'main'])
        return git.updateRefUnlessInUse(repoPath, fullRef, args)
      }
    }

    const result = await syncLocalBaseBranchToRemote(racing, fixture.repoPath, request(fixture))

    expect(result).toEqual({ ok: false, reason: 'checked_out' })
    expect(fixture.git(['rev-parse', 'main'])).toBe(fixture.localOid)
    expect(refExists(fixture, 'refs/heads/main-backup')).toBe(false)
  })

  it('keeps a commit made between the check and the write, and removes the backup', async () => {
    const fixture = await createDivergedRepo()
    const git = realGit(fixture)
    let newer = ''
    const racing: LocalBaseBranchGit = {
      ...git,
      updateRefUnlessInUse: async (repoPath, fullRef, args) => {
        const tree = fixture.git(['rev-parse', `${fixture.localOid}^{tree}`])
        newer = fixture.git(['commit-tree', tree, '-p', fixture.localOid, '-m', 'newer'])
        fixture.git(['update-ref', 'refs/heads/main', newer])
        return git.updateRefUnlessInUse(repoPath, fullRef, args)
      }
    }

    const result = await syncLocalBaseBranchToRemote(racing, fixture.repoPath, request(fixture))

    expect(result).toEqual({ ok: false, reason: 'changed' })
    expect(fixture.git(['rev-parse', 'main'])).toBe(newer)
    expect(refExists(fixture, 'refs/heads/main-backup')).toBe(false)
  })

  it('runs no reference-transaction hook', async () => {
    const fixture = await createDivergedRepo()
    const hooks = join(fixture.repoPath, '.git', 'hooks')
    await writeFile(join(hooks, 'reference-transaction'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })

    const result = await syncLocalBaseBranchToRemote(
      realGit(fixture),
      fixture.repoPath,
      request(fixture)
    )

    expect(result).toEqual({ ok: true, backupBranch: 'main-backup' })
  })
})

describe('undoLocalBaseBranchSync against real Git', () => {
  it('restores the branch and removes the untouched backup', async () => {
    const fixture = await createDivergedRepo()
    const git = realGit(fixture)
    await syncLocalBaseBranchToRemote(git, fixture.repoPath, request(fixture))

    const result = await undoLocalBaseBranchSync(git, fixture.repoPath, {
      ...request(fixture),
      backupBranch: 'main-backup'
    })

    expect(result).toEqual({ ok: true, backupKept: false })
    expect(fixture.git(['rev-parse', 'main'])).toBe(fixture.localOid)
    expect(refExists(fixture, 'refs/heads/main-backup')).toBe(false)
  })

  it('leaves a branch that moved after the sync, and the backup', async () => {
    const fixture = await createDivergedRepo()
    const git = realGit(fixture)
    await syncLocalBaseBranchToRemote(git, fixture.repoPath, request(fixture))
    const tree = fixture.git(['rev-parse', `${fixture.remoteOid}^{tree}`])
    const newer = fixture.git(['commit-tree', tree, '-p', fixture.remoteOid, '-m', 'newer'])
    fixture.git(['update-ref', 'refs/heads/main', newer])

    const result = await undoLocalBaseBranchSync(git, fixture.repoPath, {
      ...request(fixture),
      backupBranch: 'main-backup'
    })

    expect(result).toEqual({ ok: false, reason: 'changed' })
    expect(fixture.git(['rev-parse', 'main'])).toBe(newer)
    expect(fixture.git(['rev-parse', 'main-backup'])).toBe(fixture.localOid)
  })

  it('restores the branch but keeps a backup that moved since the sync', async () => {
    const fixture = await createDivergedRepo()
    const git = realGit(fixture)
    await syncLocalBaseBranchToRemote(git, fixture.repoPath, request(fixture))
    fixture.git(['update-ref', 'refs/heads/main-backup', fixture.remoteOid])

    const result = await undoLocalBaseBranchSync(git, fixture.repoPath, {
      ...request(fixture),
      backupBranch: 'main-backup'
    })

    expect(result).toEqual({ ok: true, backupKept: true })
    expect(fixture.git(['rev-parse', 'main'])).toBe(fixture.localOid)
    expect(fixture.git(['rev-parse', 'main-backup'])).toBe(fixture.remoteOid)
  })

  it('refuses to delete a branch that is not a sync backup', async () => {
    const fixture = await createDivergedRepo()
    const git = realGit(fixture)
    await syncLocalBaseBranchToRemote(git, fixture.repoPath, request(fixture))

    const result = await undoLocalBaseBranchSync(git, fixture.repoPath, {
      ...request(fixture),
      backupBranch: 'develop'
    })

    expect(result).toMatchObject({ ok: false, reason: 'error' })
    expect(fixture.git(['rev-parse', 'main'])).toBe(fixture.remoteOid)
  })
})

describe('isBackupBranchFor', () => {
  it('accepts only the names Sync picks', () => {
    expect(isBackupBranchFor('main', 'main-backup')).toBe(true)
    expect(isBackupBranchFor('main', 'main-backup-12')).toBe(true)
    expect(isBackupBranchFor('main', 'main-backup-0')).toBe(false)
    expect(isBackupBranchFor('main', 'main-backupx')).toBe(false)
    expect(isBackupBranchFor('main', 'main')).toBe(false)
  })
})
