import { execFile, execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseWorktreeList } from '../../git/worktrees/git-worktree-porcelain-parser'
import { inspectLocalBaseBranch, type LocalBaseBranchGit } from './local-base-branch-fast-forward'
import {
  reconcileUncertainSync,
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
  // Hooks, `git bisect run` and `rebase --exec` export GIT_DIR and friends; they would point Git at the launching repo.
  const {
    GIT_DIR: _gitDir,
    GIT_WORK_TREE: _workTree,
    GIT_INDEX_FILE: _indexFile,
    GIT_COMMON_DIR: _commonDir,
    ...inherited
  } = process.env
  const env = {
    ...inherited,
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

/** `inWindow` runs after the in-use check passed and before Git starts: where nothing locks out a checkout. */
function realGit(fixture: Fixture, inWindow?: () => void): LocalBaseBranchGit {
  const exec = (args: string[], cwd: string, stdin?: string) =>
    new Promise<{ stdout: string }>((resolve, reject) => {
      const child = execFile(
        'git',
        args,
        { cwd, env: fixture.env, encoding: 'utf8' },
        (error, stdout, stderr) =>
          error ? reject(Object.assign(error, { stdout, stderr })) : resolve({ stdout })
      )
      child.stdin?.end(stdin ?? '')
    })
  const ownerOf = async (repoPath: string, fullRef: string) =>
    parseWorktreeList((await exec(['worktree', 'list', '--porcelain'], repoPath)).stdout).find(
      (wt) => wt.branch === fullRef
    )?.path
  const readBranchUse = async (repoPath: string, fullRef: string) => ({
    reserved: false,
    ownerPath: await ownerOf(repoPath, fullRef)
  })
  return {
    exec,
    readBranchUse,
    readBranchUseAfterWrite: readBranchUse,
    updateRefUnlessInUse: async (repoPath, fullRef, args, stdin) => {
      if (await ownerOf(repoPath, fullRef)) {
        return false
      }
      inWindow?.()
      await exec(args, repoPath, stdin)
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

const tipOf = (fixture: Fixture, ref: string): string => fixture.git(['rev-parse', ref])

const newCommitOn = (fixture: Fixture, parent: string, message: string): string =>
  fixture.git([
    'commit-tree',
    fixture.git(['rev-parse', `${parent}^{tree}`]),
    '-p',
    parent,
    '-m',
    message
  ])

/** The checkout, index and files Sync must never touch. */
const checkoutState = (fixture: Fixture) => ({
  head: fixture.git(['symbolic-ref', 'HEAD']),
  index: fixture.git(['ls-files', '--stage']),
  status: fixture.git(['status', '--porcelain'])
})

/** Runs `before` right as the transaction is admitted, as another writer would. */
function withWriteHook(
  git: LocalBaseBranchGit,
  before: () => void,
  after?: 'commit-then-lose-reply' | 'lose-reply-before-write'
): LocalBaseBranchGit {
  return {
    ...git,
    updateRefUnlessInUse: async (repoPath, fullRef, args, stdin) => {
      before()
      if (after === 'lose-reply-before-write') {
        throw new Error('transport closed')
      }
      const moved = await git.updateRefUnlessInUse(repoPath, fullRef, args, stdin)
      if (after === 'commit-then-lose-reply') {
        throw new Error('transport closed')
      }
      return moved
    }
  }
}

describe('local-only commit count from the inspection', () => {
  const refs = (fixture: Fixture) => ({
    repoPath: fixture.repoPath,
    fullRef: 'refs/heads/main',
    remoteTrackingRef: 'refs/remotes/origin/main'
  })

  it('reports how many commits only the local branch has', async () => {
    const fixture = await createDivergedRepo()
    expect(await inspectLocalBaseBranch(realGit(fixture), refs(fixture))).toEqual({
      status: 'skipped_not_fast_forward',
      localOnly: { commits: 2, localOid: fixture.localOid, remoteOid: fixture.remoteOid }
    })
  })

  it('gives no count when Git cannot say the repo is complete', async () => {
    const fixture = await createDivergedRepo()
    const git = realGit(fixture)
    const probeFails: LocalBaseBranchGit = {
      ...git,
      exec: (args, cwd) =>
        args.includes('--is-shallow-repository')
          ? Promise.reject(new Error('probe failed'))
          : git.exec(args, cwd)
    }
    expect(await inspectLocalBaseBranch(probeFails, refs(fixture))).toEqual({
      status: 'skipped_not_fast_forward'
    })
  })
})

describe('syncLocalBaseBranchToRemote against real Git', () => {
  it('saves the local tip on a backup branch and moves the branch, touching no checkout', async () => {
    const fixture = await createDivergedRepo()
    await writeFile(join(fixture.repoPath, 'version.txt'), 'my edit\n')
    const before = checkoutState(fixture)

    const result = await syncLocalBaseBranchToRemote(
      realGit(fixture),
      fixture.repoPath,
      request(fixture)
    )

    expect(result).toEqual({ status: 'synced', backupBranch: 'main-backup' })
    expect(tipOf(fixture, 'main')).toBe(fixture.remoteOid)
    expect(tipOf(fixture, 'main-backup')).toBe(fixture.localOid)
    expect(checkoutState(fixture)).toEqual(before)
    expect(await readFile(join(fixture.repoPath, 'version.txt'), 'utf8')).toBe('my edit\n')
  })

  it('skips backup names taken in any letter case or as a folder of branches', async () => {
    const fixture = await createDivergedRepo()
    fixture.git(['branch', 'MAIN-Backup', fixture.remoteOid])
    fixture.git(['pack-refs', '--all'])
    fixture.git(['branch', 'main-backup-2/nested', fixture.remoteOid])

    const result = await syncLocalBaseBranchToRemote(
      realGit(fixture),
      fixture.repoPath,
      request(fixture)
    )

    expect(result).toEqual({ status: 'synced', backupBranch: 'main-backup-3' })
    expect(tipOf(fixture, 'MAIN-Backup')).toBe(fixture.remoteOid)
    expect(tipOf(fixture, 'main-backup-3')).toBe(fixture.localOid)
  })

  it('refuses when the branch moved after the card was shown', async () => {
    const fixture = await createDivergedRepo()
    const newer = newCommitOn(fixture, fixture.localOid, 'newer')
    fixture.git(['update-ref', 'refs/heads/main', newer])

    const result = await syncLocalBaseBranchToRemote(
      realGit(fixture),
      fixture.repoPath,
      request(fixture)
    )

    expect(result).toEqual({ status: 'failed', reason: 'changed' })
    expect(tipOf(fixture, 'main')).toBe(newer)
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

    expect(result).toEqual({ status: 'failed', reason: 'checked_out' })
    expect(tipOf(fixture, 'main')).toBe(fixture.localOid)
    expect(refExists(fixture, 'refs/heads/main-backup')).toBe(false)
  })

  it('writes nothing when a checkout claims the branch as the write is admitted', async () => {
    const fixture = await createDivergedRepo()
    const racing = withWriteHook(realGit(fixture), () =>
      fixture.git(['checkout', '--quiet', 'main'])
    )

    const result = await syncLocalBaseBranchToRemote(racing, fixture.repoPath, request(fixture))

    expect(result).toEqual({ status: 'failed', reason: 'checked_out' })
    expect(tipOf(fixture, 'main')).toBe(fixture.localOid)
    expect(refExists(fixture, 'refs/heads/main-backup')).toBe(false)
  })

  it('writes nothing, not even the backup, when a commit lands as the write is admitted', async () => {
    const fixture = await createDivergedRepo()
    const newer = newCommitOn(fixture, fixture.localOid, 'newer')
    const racing = withWriteHook(realGit(fixture), () =>
      fixture.git(['update-ref', 'refs/heads/main', newer])
    )

    const result = await syncLocalBaseBranchToRemote(racing, fixture.repoPath, request(fixture))

    expect(result).toEqual({ status: 'failed', reason: 'changed' })
    expect(tipOf(fixture, 'main')).toBe(newer)
    expect(refExists(fixture, 'refs/heads/main-backup')).toBe(false)
  })

  it('leaves a backup name another writer takes as the write is admitted, and uses the next', async () => {
    const fixture = await createDivergedRepo()
    let raced = false
    const racing = withWriteHook(realGit(fixture), () => {
      if (!raced) {
        raced = true
        fixture.git(['branch', 'main-backup', fixture.remoteOid])
      }
    })

    const result = await syncLocalBaseBranchToRemote(racing, fixture.repoPath, request(fixture))

    expect(result).toEqual({ status: 'synced', backupBranch: 'main-backup-2' })
    expect(tipOf(fixture, 'main-backup')).toBe(fixture.remoteOid)
    expect(tipOf(fixture, 'main-backup-2')).toBe(fixture.localOid)
    expect(tipOf(fixture, 'main')).toBe(fixture.remoteOid)
  })

  it('calls a write whose reply was lost uncertain, then reconciles it from the refs', async () => {
    const fixture = await createDivergedRepo()
    const git = realGit(fixture)
    const lossy = withWriteHook(git, () => {}, 'commit-then-lose-reply')

    const result = await syncLocalBaseBranchToRemote(lossy, fixture.repoPath, request(fixture))

    expect(result).toEqual({ status: 'uncertain', backupBranch: 'main-backup' })
    expect(tipOf(fixture, 'main-backup')).toBe(fixture.localOid)
    expect(
      await reconcileUncertainSync(git, fixture.repoPath, request(fixture), 'main-backup')
    ).toEqual({ status: 'synced', backupBranch: 'main-backup' })
  })

  it('never reports a lost write as failed, since Git may still finish it', async () => {
    const fixture = await createDivergedRepo()
    const git = realGit(fixture)
    const lossy = withWriteHook(git, () => {}, 'lose-reply-before-write')

    const result = await syncLocalBaseBranchToRemote(lossy, fixture.repoPath, request(fixture))

    expect(result).toEqual({ status: 'uncertain', backupBranch: 'main-backup' })
    expect(tipOf(fixture, 'main')).toBe(fixture.localOid)
    expect(refExists(fixture, 'refs/heads/main-backup')).toBe(false)
    expect(
      await reconcileUncertainSync(git, fixture.repoPath, request(fixture), 'main-backup')
    ).toEqual({ status: 'uncertain', backupBranch: 'main-backup' })

    // The abandoned child completes after the caller gave up: the next status reads it as synced.
    execFileSync('git', ['update-ref', '--stdin'], {
      cwd: fixture.repoPath,
      env: fixture.env,
      input: `create refs/heads/main-backup ${fixture.localOid}\nupdate refs/heads/main ${fixture.remoteOid} ${fixture.localOid}\n`
    })
    expect(
      await reconcileUncertainSync(git, fixture.repoPath, request(fixture), 'main-backup')
    ).toEqual({ status: 'synced', backupBranch: 'main-backup' })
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

    expect(result).toEqual({ status: 'synced', backupBranch: 'main-backup' })
  })

  it('refuses a shallow repo, a symbolic branch and an all-zero id', async () => {
    const fixture = await createDivergedRepo()
    const git = realGit(fixture)
    const shallow: LocalBaseBranchGit = {
      ...git,
      exec: (args, cwd) =>
        args.includes('--is-shallow-repository')
          ? Promise.resolve({ stdout: 'true\n' })
          : git.exec(args, cwd)
    }
    fixture.git(['symbolic-ref', 'refs/heads/alias', 'refs/heads/main'])
    const zero = '0'.repeat(fixture.localOid.length)

    expect(await syncLocalBaseBranchToRemote(shallow, fixture.repoPath, request(fixture))).toEqual({
      status: 'failed',
      reason: 'not_eligible'
    })
    expect(
      await syncLocalBaseBranchToRemote(git, fixture.repoPath, {
        ...request(fixture),
        localBranch: 'alias'
      })
    ).toEqual({ status: 'failed', reason: 'not_eligible' })
    expect(
      await syncLocalBaseBranchToRemote(git, fixture.repoPath, {
        ...request(fixture),
        localOid: zero
      })
    ).toEqual({ status: 'failed', reason: 'not_eligible' })
    expect(tipOf(fixture, 'main')).toBe(fixture.localOid)
    expect(refExists(fixture, 'refs/heads/main-backup')).toBe(false)
  })
})

// Git has no lock between a ref write and a checkout; a write that may have moved HEAD under one must never read clean.
describe('a checkout that claims the branch between the in-use check and the write', () => {
  it('flags a Sync', async () => {
    const fixture = await createDivergedRepo()
    const racing = realGit(fixture, () => fixture.git(['checkout', '--quiet', 'main']))

    const result = await syncLocalBaseBranchToRemote(racing, fixture.repoPath, request(fixture))

    expect(result).toEqual({ status: 'synced', backupBranch: 'main-backup', checkedOutAfter: true })
    expect(fixture.git(['symbolic-ref', 'HEAD'])).toBe('refs/heads/main')
    expect(tipOf(fixture, 'main')).toBe(fixture.remoteOid)
    expect(tipOf(fixture, 'main-backup')).toBe(fixture.localOid)
  })

  it('flags a Sync whose probe after the write failed', async () => {
    const fixture = await createDivergedRepo()
    const git = realGit(fixture)
    const blind: LocalBaseBranchGit = {
      ...git,
      readBranchUseAfterWrite: () => Promise.reject(new Error('probe failed'))
    }

    const result = await syncLocalBaseBranchToRemote(blind, fixture.repoPath, request(fixture))

    expect(result).toEqual({ status: 'synced', backupBranch: 'main-backup', checkedOutAfter: true })
    expect(tipOf(fixture, 'main')).toBe(fixture.remoteOid)
    expect(tipOf(fixture, 'main-backup')).toBe(fixture.localOid)
  })

  it('flags an Undo', async () => {
    const fixture = await createDivergedRepo()
    await syncLocalBaseBranchToRemote(realGit(fixture), fixture.repoPath, request(fixture))
    const racing = realGit(fixture, () => fixture.git(['checkout', '--quiet', 'main']))

    const result = await undoLocalBaseBranchSync(racing, fixture.repoPath, {
      ...request(fixture),
      backupBranch: 'main-backup'
    })

    expect(result).toEqual({
      status: 'restored',
      backupBranch: 'main-backup',
      checkedOutAfter: true
    })
    expect(fixture.git(['symbolic-ref', 'HEAD'])).toBe('refs/heads/main')
    expect(tipOf(fixture, 'main')).toBe(fixture.localOid)
    expect(tipOf(fixture, 'main-backup')).toBe(fixture.localOid)
  })

  it('flags an Undo, and a reconciled Sync, whose probe ran out of time', async () => {
    const fixture = await createDivergedRepo()
    const git = realGit(fixture)
    const timedOut: LocalBaseBranchGit = {
      ...git,
      readBranchUseAfterWrite: () => Promise.resolve(undefined)
    }
    await syncLocalBaseBranchToRemote(git, fixture.repoPath, request(fixture))

    expect(
      await reconcileUncertainSync(timedOut, fixture.repoPath, request(fixture), 'main-backup')
    ).toEqual({ status: 'synced', backupBranch: 'main-backup', checkedOutAfter: true })

    const result = await undoLocalBaseBranchSync(timedOut, fixture.repoPath, {
      ...request(fixture),
      backupBranch: 'main-backup'
    })

    expect(result).toEqual({
      status: 'restored',
      backupBranch: 'main-backup',
      checkedOutAfter: true
    })
    expect(fixture.git(['symbolic-ref', 'HEAD'])).toBe('refs/heads/develop')
    expect(tipOf(fixture, 'main')).toBe(fixture.localOid)
    expect(tipOf(fixture, 'main-backup')).toBe(fixture.localOid)
  })
})

describe('undoLocalBaseBranchSync against real Git', () => {
  it('restores the branch and always keeps the backup', async () => {
    const fixture = await createDivergedRepo()
    const git = realGit(fixture)
    await syncLocalBaseBranchToRemote(git, fixture.repoPath, request(fixture))

    const result = await undoLocalBaseBranchSync(git, fixture.repoPath, {
      ...request(fixture),
      backupBranch: 'main-backup'
    })

    expect(result).toEqual({ status: 'restored', backupBranch: 'main-backup' })
    expect(tipOf(fixture, 'main')).toBe(fixture.localOid)
    expect(tipOf(fixture, 'main-backup')).toBe(fixture.localOid)
  })

  it('leaves a branch that moved after the sync', async () => {
    const fixture = await createDivergedRepo()
    const git = realGit(fixture)
    await syncLocalBaseBranchToRemote(git, fixture.repoPath, request(fixture))
    const newer = newCommitOn(fixture, fixture.remoteOid, 'newer')
    fixture.git(['update-ref', 'refs/heads/main', newer])

    const result = await undoLocalBaseBranchSync(git, fixture.repoPath, {
      ...request(fixture),
      backupBranch: 'main-backup'
    })

    expect(result).toEqual({ status: 'failed', reason: 'changed' })
    expect(tipOf(fixture, 'main')).toBe(newer)
    expect(tipOf(fixture, 'main-backup')).toBe(fixture.localOid)
  })

  it('reports a failed read of the branch as a Git error, not as a moved branch', async () => {
    const fixture = await createDivergedRepo()
    const git = realGit(fixture)
    await syncLocalBaseBranchToRemote(git, fixture.repoPath, request(fixture))
    let failNextRead = true
    const flaky: LocalBaseBranchGit = {
      ...git,
      exec: (args, cwd) => {
        if (failNextRead && args.includes('refs/heads/main^{commit}')) {
          failNextRead = false
          return Promise.reject(new Error('transient read failure'))
        }
        return git.exec(args, cwd)
      }
    }

    const result = await undoLocalBaseBranchSync(flaky, fixture.repoPath, {
      ...request(fixture),
      backupBranch: 'main-backup'
    })

    expect(result).toMatchObject({ status: 'failed', reason: 'error' })
    expect(tipOf(fixture, 'main')).toBe(fixture.remoteOid)
  })
})
