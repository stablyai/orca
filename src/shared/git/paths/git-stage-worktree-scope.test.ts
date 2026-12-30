import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { stageGitWorktreeScope } from './git-stage-worktree-scope'

let repo: string

afterEach(() => {
  rmSync(repo, { recursive: true, force: true })
})

function git(args: string[], stdin?: string): string {
  return execFileSync('git', args, {
    cwd: repo,
    input: stdin,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: join(repo, 'no-global'), GIT_CONFIG_NOSYSTEM: '1' },
    stdio: ['pipe', 'pipe', 'pipe']
  })
}

function write(path: string, text: string): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true })
  writeFileSync(join(repo, path), text)
}

describe('stageGitWorktreeScope with unresolved conflicts', () => {
  it('stages valid changes when an uninitialized nested repository refuses Stage All', async () => {
    repo = mkdtempSync(join(tmpdir(), 'orca-stage-scope-'))
    git(['init', '--quiet', '-b', 'main'])
    git(['config', 'user.name', 'Orca Test'])
    git(['config', 'user.email', 'orca@example.test'])
    write('edited.txt', 'old\n')
    git(['add', '.'])
    git(['commit', '--quiet', '-m', 'base'])
    write('edited.txt', 'new\n')
    mkdirSync(join(repo, 'nested'))
    execFileSync('git', ['init', '--quiet'], { cwd: join(repo, 'nested') })

    await expect(
      stageGitWorktreeScope('all', async (args, stdin) => ({ stdout: git(args, stdin) }))
    ).rejects.toThrow('does not have a commit checked out')

    expect(git(['diff', '--cached', '--name-only'])).toBe('edited.txt\n')
  })

  it('stages untracked files but none inside a shared link', async () => {
    repo = mkdtempSync(join(tmpdir(), 'orca-stage-scope-'))
    git(['init', '--quiet', '-b', 'main'])
    git(['config', 'user.name', 'Orca Test'])
    git(['config', 'user.email', 'orca@example.test'])
    write('conflicted.txt', 'base\n')
    git(['add', '.'])
    git(['commit', '--quiet', '-m', 'base'])
    git(['checkout', '--quiet', '-b', 'feature'])
    write('conflicted.txt', 'feature\n')
    git(['commit', '--quiet', '-am', 'feature'])
    git(['checkout', '--quiet', 'main'])
    write('conflicted.txt', 'main\n')
    git(['commit', '--quiet', '-am', 'main'])
    expect(() => git(['merge', 'feature'])).toThrow()
    // A plain directory stands in for the junction Git for Windows walks as one.
    for (const path of [
      'docs-local/f1.txt',
      'docs-local2/x',
      'sub/docs-local/f2.txt',
      'mine.txt'
    ]) {
      write(path, 'new\n')
    }

    await stageGitWorktreeScope('all', async (args, stdin) => ({ stdout: git(args, stdin) }), {
      excludedUntrackedPaths: ['docs-local']
    })

    expect(git(['diff', '--cached', '--name-only']).split('\n').filter(Boolean).sort()).toEqual([
      'conflicted.txt',
      'docs-local2/x',
      'mine.txt',
      'sub/docs-local/f2.txt'
    ])
  })
})
