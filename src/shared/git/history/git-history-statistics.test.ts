import { runProcess } from '@orca/process-host'
import { mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { loadGitHistoryFromExecutor } from './git-history-execution'
import { removeTree } from '../../file-write/windows-transient-lock-removal'
import type { GitHistoryExecutor } from './git-history-types'

// 隔离用户 Git 配置，保留原始输出末尾的统计记录和分隔符。
async function createRealGitHistoryFixture(prefix: string) {
  const root = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_'))
    ),
    GIT_CONFIG_GLOBAL: join(root, 'no-global'),
    GIT_CONFIG_NOSYSTEM: '1'
  }
  const git: GitHistoryExecutor = async (args, cwd, input) => {
    const result = await runProcess({
      program: process.env.ORCA_TEST_GIT_BINARY ?? 'git',
      args,
      cwd,
      env,
      ...(input === undefined ? {} : { input }),
      timeoutMs: 10_000,
      maxOutputBytes: 1024 * 1024
    })
    if (result.code !== 0 || result.timedOut || result.outputTruncated) {
      throw new Error(`git ${args[0]} failed: ${result.stderr}`)
    }
    return { stdout: result.stdout }
  }
  return { root, git, cleanup: () => removeTree(root) }
}

/** A history whose page ends on a normal commit and carries merge and empty commits above it. */
async function createStatisticsFixture() {
  const fixture = await createRealGitHistoryFixture('orca-history-statistics-')
  const { root: directory, git } = fixture
  await git(['init', '--quiet'], directory)
  await git(['symbolic-ref', 'HEAD', 'refs/heads/main'], directory)
  await git(['config', 'user.name', 'Fixture'], directory)
  await git(['config', 'user.email', 'fixture@example.test'], directory)
  await writeFile(join(directory, 'base.txt'), 'one\ntwo\n')
  await git(['add', 'base.txt'], directory)
  await git(['commit', '--quiet', '-m', 'Base'], directory)
  await git(['checkout', '--quiet', '-b', 'side'], directory)
  await writeFile(join(directory, 'side.txt'), 'side\n')
  await git(['add', 'side.txt'], directory)
  await git(['commit', '--quiet', '-m', 'Side change'], directory)
  await git(['checkout', '--quiet', 'main'], directory)
  await writeFile(join(directory, 'main.txt'), 'main\n')
  await git(['add', 'main.txt'], directory)
  await git(['commit', '--quiet', '-m', 'Main change'], directory)
  await git(['merge', '--quiet', '--no-ff', 'side', '-m', 'Merge side'], directory)
  await git(['commit', '--quiet', '--allow-empty', '-m', 'Empty commit'], directory)
  return fixture
}

/** Records every git argv so a test can prove the `--shortstat` cost is paid only on request. */
function recordCommands(git: GitHistoryExecutor) {
  const commands: string[][] = []
  const recordingGit: GitHistoryExecutor = (args, cwd, input) => {
    commands.push(args)
    return git(args, cwd, input)
  }
  return { commands, recordingGit }
}

it('reads no statistics and appends no --shortstat by default', async () => {
  const { root: directory, git, cleanup } = await createStatisticsFixture()
  try {
    const { commands, recordingGit } = recordCommands(git)
    const page = await loadGitHistoryFromExecutor(recordingGit, directory, { limit: 50 })

    expect(page.items).toHaveLength(5)
    expect(page.items.filter((item) => item.statistics !== undefined)).toEqual([])
    expect(commands.some((args) => args.includes('--shortstat'))).toBe(false)
  } finally {
    await cleanup()
  }
})

it('attributes shortstat to each commit when asked, the oldest page row included', async () => {
  const { root: directory, git, cleanup } = await createStatisticsFixture()
  try {
    const { commands, recordingGit } = recordCommands(git)
    const page = await loadGitHistoryFromExecutor(recordingGit, directory, {
      limit: 50,
      includeStatistics: true
    })

    const bySubject = new Map(page.items.map((item) => [item.subject, item.statistics]))
    expect(bySubject.get('Base')).toEqual({ files: 1, insertions: 2, deletions: 0 })
    expect(bySubject.get('Main change')).toEqual({ files: 1, insertions: 1, deletions: 0 })
    expect(bySubject.get('Side change')).toEqual({ files: 1, insertions: 1, deletions: 0 })
    // Git prints no shortstat for a merge commit or an empty one; the host must not invent zeros.
    expect(bySubject.get('Merge side')).toBeUndefined()
    expect(bySubject.get('Empty commit')).toBeUndefined()
    // The oldest commit's shortstat trails the output instead of leading a record.
    expect(page.items.at(-1)?.subject).toBe('Base')
    expect(page.items.at(-1)?.statistics).toEqual({ files: 1, insertions: 2, deletions: 0 })
    expect(commands.filter((args) => args.includes('--shortstat'))).toHaveLength(1)
  } finally {
    await cleanup()
  }
})

it('keeps --shortstat off a branch list page even when statistics are asked for', async () => {
  const { root: directory, git, cleanup } = await createRealGitHistoryFixture('orca-history-stats-')
  try {
    await git(['init', '--quiet'], directory)
    await git(['symbolic-ref', 'HEAD', 'refs/heads/main'], directory)
    await git(['config', 'user.name', 'Fixture'], directory)
    await git(['config', 'user.email', 'fixture@example.test'], directory)
    await writeFile(join(directory, 'base.txt'), 'base\n')
    await git(['add', 'base.txt'], directory)
    await git(['commit', '--quiet', '-m', 'Base'], directory)
    await git(['checkout', '--quiet', '-b', 'feature'], directory)
    await writeFile(join(directory, 'feature.txt'), 'feature\n')
    await git(['add', 'feature.txt'], directory)
    await git(['commit', '--quiet', '-m', 'Feature change'], directory)

    const { commands, recordingGit } = recordCommands(git)
    const page = await loadGitHistoryFromExecutor(recordingGit, directory, {
      baseRef: 'main',
      branchOnly: true,
      branchListOnly: true,
      includeStatistics: true
    })

    expect(page.items.map(({ subject, statistics }) => [subject, statistics])).toEqual([
      ['Feature change', undefined]
    ])
    expect(commands.some((args) => args.includes('--shortstat'))).toBe(false)
  } finally {
    await cleanup()
  }
})
