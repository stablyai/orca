import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()

describe('e2e repo seeding under an inherited git env', () => {
  const dirs: string[] = []
  afterEach(() => {
    delete process.env.GIT_DIR
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  // `git bisect run`, hooks and `rebase --exec` export GIT_DIR; seeding's `git init` once re-initialised that repo as bare.
  it('leaves the repo named by GIT_DIR untouched', async () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'orca-e2e-git-env-')))
    dirs.push(root)
    const main = path.join(root, 'main')
    execFileSync('git', ['init', '-q', main])
    git(
      main,
      '-c',
      'user.name=a',
      '-c',
      'user.email=a@b',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'x'
    )
    git(main, 'worktree', 'add', '-q', '--detach', path.join(root, 'linked'))

    process.env.GIT_DIR = path.join(main, '.git', 'worktrees', 'linked')
    vi.resetModules()
    await import('../playwright.config')
    const { seedTestRepository } = await import('./global-setup')
    const seeded = seedTestRepository()
    for (const line of git(seeded, 'worktree', 'list', '--porcelain').split('\n')) {
      if (line.startsWith('worktree ')) {
        dirs.push(line.slice('worktree '.length))
      }
    }

    const commonConfig = path.join(main, '.git', 'config')
    expect(git(root, 'config', '-f', commonConfig, 'core.bare')).toBe('false')
    expect(() => git(root, 'config', '-f', commonConfig, 'user.name')).toThrow()
    expect(git(seeded, 'log', '-1', '--format=%s')).toBe('Initial commit for E2E tests')
  })
})
