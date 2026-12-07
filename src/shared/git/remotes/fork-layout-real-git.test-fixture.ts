import { execFile, execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** A checkout whose origin is a fork, with a parent (upstream) and a contributor's fork, all local bare repos. */
export function createForkLayout(tempPaths: string[]) {
  const root = mkdtempSync(join(tmpdir(), 'orca-fork-layout-'))
  tempPaths.push(root)
  const repoPath = join(root, 'repo')
  // Local config only: Git and the code under test must agree whatever the machine's config says.
  const env = {
    ...process.env,
    HOME: root,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(root, 'none')
  }
  const gitIn = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, { cwd, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] })
  const git = (...args: string[]): string => gitIn(repoPath, ...args)
  const runGit = (args: string[]): Promise<{ stdout: string }> =>
    execFileAsync('git', args, { cwd: repoPath, env })

  execFileSync('git', ['init', '--quiet', '-b', 'main', repoPath], { env })
  git('config', 'user.name', 'Orca Test')
  git('config', 'user.email', 'orca@example.test')
  git('config', 'commit.gpgSign', 'false')
  git('config', 'core.hooksPath', '.git/no-hooks')
  git('commit', '--quiet', '--allow-empty', '-m', 'init')
  for (const remote of ['origin', 'upstream', 'contributor']) {
    const barePath = join(root, `${remote}.git`)
    execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', barePath], { env })
    git('remote', 'add', remote, barePath)
    git('push', '--quiet', remote, 'main')
  }
  git('push', '--quiet', 'contributor', 'main:feature')
  git('fetch', '--quiet', '--all')
  for (const remote of ['origin', 'upstream', 'contributor']) {
    git('remote', 'set-head', remote, 'main')
  }
  const commit = (message: string): string => {
    git('commit', '--quiet', '--allow-empty', '-m', message)
    return git('rev-parse', 'HEAD').trim()
  }
  const remoteBranchTip = (remote: string, branch: string): string | null => {
    const out = gitIn(
      join(root, `${remote}.git`),
      'for-each-ref',
      '--format=%(objectname)',
      `refs/heads/${branch}`
    ).trim()
    return out || null
  }
  return { repoPath, git, runGit, commit, remoteBranchTip }
}
