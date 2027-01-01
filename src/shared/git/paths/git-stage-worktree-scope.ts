import { encodeGitPathspecs } from './git-pathspec-stdin'

/** Host-side staging covers paths omitted by capped status listings: all includes untracked, tracked excludes them. */
export type GitStageWorktreeScope = 'all' | 'tracked'

/** What a host that ran a scoped stage replies with; a host without scope support replies without it. */
export type GitStageWorktreeScopeReceipt = { stagedScope: GitStageWorktreeScope }

export function parseGitStageWorktreeScope(value: unknown): GitStageWorktreeScope | undefined {
  return value === 'all' || value === 'tracked' ? value : undefined
}

export const GIT_STAGE_WORKTREE_SCOPE_UNSUPPORTED_MESSAGE =
  'The Orca version running this workspace cannot stage changes beyond the ones listed, so nothing was staged. Update Orca on that host, or stage from a terminal.'

/** Older hosts strip scope and stage the empty filePaths list; require a receipt before reporting stage-all success. */
export function requireGitStageWorktreeScopeReceipt(
  reply: unknown,
  scope: GitStageWorktreeScope
): void {
  if (
    typeof reply === 'object' &&
    reply !== null &&
    'stagedScope' in reply &&
    reply.stagedScope === scope
  ) {
    return
  }
  throw new Error(GIT_STAGE_WORKTREE_SCOPE_UNSUPPORTED_MESSAGE)
}

/** With --ignore-errors, Git exits 1 after staging every path it could; a refused batch exits 128. */
export function isPartialStageFailure(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 1
}

type GitStageRunner = (args: string[], stdin?: string) => Promise<{ stdout: string }>

type StageGitWorktreeScopeOptions = {
  /** Untracked paths `all` must skip: verified Orca shared symlinks that Git does not ignore. */
  excludedUntrackedPaths?: readonly string[]
}

function nulSeparatedPaths(stdout: string): string[] {
  return stdout.split('\0').filter(Boolean)
}

export async function stageGitWorktreeScope(
  scope: GitStageWorktreeScope,
  runGit: GitStageRunner,
  options: StageGitWorktreeScopeOptions = {}
): Promise<GitStageWorktreeScopeReceipt> {
  const excluded = scope === 'all' ? (options.excludedUntrackedPaths ?? []) : []
  // Why: exclude pathspecs keep Git from walking into a link (a junction's whole tree on Windows).
  const untrackedPathspecs = ['--', '.', ...excluded.map((path) => `:(exclude,literal)${path}`)]
  // --relative keeps folder workspaces inside their own portion of a larger repo.
  const unresolved = nulSeparatedPaths(
    (await runGit(['diff', '--name-only', '--relative', '-z', '--diff-filter=U'])).stdout
  )
  if (unresolved.length === 0) {
    if (excluded.length === 0) {
      await runGit(['add', '--ignore-errors', scope === 'all' ? '--all' : '--update', '--', '.'])
      return { stagedScope: scope }
    }
    // Why: the exclude must only hide the untracked link; tracked changes at that path still stage.
    let partialFailure: unknown
    try {
      await runGit(['add', '--ignore-errors', '--update', '--', '.'])
    } catch (error) {
      if (!isPartialStageFailure(error)) {
        throw error
      }
      partialFailure = error
    }
    await runGit(['add', '--ignore-errors', '--all', ...untrackedPathspecs])
    if (partialFailure !== undefined) {
      throw partialFailure
    }
    return { stagedScope: scope }
  }
  // Why: `git add` resolves an unmerged path even under an exclude pathspec, so name the rest instead.
  const unresolvedSet = new Set(unresolved)
  const tracked = nulSeparatedPaths(
    (await runGit(['diff', '--name-only', '--relative', '-z'])).stdout
  ).filter((path) => !unresolvedSet.has(path))
  const listUntracked = ['ls-files', '-z', '--others', '--exclude-standard', ...untrackedPathspecs]
  const untracked = scope === 'all' ? nulSeparatedPaths((await runGit(listUntracked)).stdout) : []
  let partialFailure: unknown
  // Why: plain add exits 1 for a tracked file inside an ignored folder; --update stages it cleanly.
  for (const [flags, paths] of [
    [['--update'], tracked],
    [[], untracked]
  ]) {
    if (paths.length === 0) {
      continue
    }
    try {
      await runGit(
        ['add', '--ignore-errors', ...flags, '--pathspec-from-file=-', '--pathspec-file-nul'],
        encodeGitPathspecs(paths.map((path) => `:(literal)${path}`))
      )
    } catch (error) {
      if (!isPartialStageFailure(error)) {
        throw error
      }
      partialFailure = error
    }
  }
  if (partialFailure !== undefined) {
    throw partialFailure
  }
  return { stagedScope: scope }
}
