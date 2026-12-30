import { resolveWorktreeAddBaseRef } from '../../worktree/base-refs/base-ref'
import { trimGitSpace } from '../refs/git-ref-text'
import { gitHistoryRefFromFullName } from './git-history-log-parser'
import type { GitHistoryExecutor, GitHistoryItemRef } from './git-history-types'

export async function resolveCommit(
  git: GitHistoryExecutor,
  cwd: string,
  ref: string
): Promise<string | null> {
  if (!ref || ref.startsWith('-')) {
    return null
  }
  try {
    const { stdout } = await git(
      ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`],
      cwd
    )
    const oid = stdout.trim()
    return oid || null
  } catch {
    return null
  }
}

async function resolveSymbolicFullName(
  git: GitHistoryExecutor,
  cwd: string,
  ref: string
): Promise<string | null> {
  if (!ref || ref.startsWith('-')) {
    return null
  }
  try {
    const { stdout } = await git(
      ['rev-parse', '--symbolic-full-name', '--end-of-options', ref],
      cwd
    )
    // --symbolic-full-name echoes --end-of-options; skip it or branches/tags fall through ref-prefix checks as commits.
    return stdout.split(/\r?\n/).find((line) => line && line !== '--end-of-options') ?? null
  } catch {
    return null
  }
}

export async function resolveNamedRef(
  git: GitHistoryExecutor,
  cwd: string,
  ref: string | null | undefined
): Promise<GitHistoryItemRef | undefined> {
  const normalized = trimGitSpace(ref ?? '')
  if (!normalized || normalized.startsWith('-')) {
    return undefined
  }
  const [revision, fullName] = await Promise.all([
    resolveCommit(git, cwd, normalized),
    resolveSymbolicFullName(git, cwd, normalized)
  ])
  return revision ? gitHistoryRefFromFullName(fullName, normalized, revision) : undefined
}

export async function resolveBranchPageBaseRef(
  git: GitHistoryExecutor,
  cwd: string,
  ref: string | null | undefined
): Promise<GitHistoryItemRef | undefined> {
  const named = await resolveNamedRef(git, cwd, ref)
  if (!ref || !named || named.category === 'branches' || named.category === 'remote branches') {
    return named
  }
  // A tag can shadow the branch's short name; qualify it as branch compare does so both use one base.
  const typed = trimGitSpace(ref)
  const qualified = await resolveWorktreeAddBaseRef(
    typed,
    async (candidate) => (await resolveCommit(git, cwd, candidate)) !== null
  )
  return qualified === typed ? named : resolveNamedRef(git, cwd, qualified)
}
