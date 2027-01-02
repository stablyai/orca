// Live and prior workspace roots a saved session's cwd is matched against.

import { parseWslUncPath } from '../../file-access/wsl-paths'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import {
  createNormalizedPathInsideOrEqualMatcher,
  isRuntimePathAbsolute,
  normalizeRuntimePathForComparison
} from '../../file-access/cross-platform-path'
import type { Worktree } from '../../worktree/types'
import { isFloatingWorkspaceId } from '../../workspace/identity/floating-workspace-worktree'
import { parseWorkspaceKey } from '../../workspace/identity/workspace-scope'
import { aiVaultPriorWorktreePaths } from '../scanning/ai-vault-prior-worktree-paths'
import { aiVaultWorkspaceScopeRoot } from '../scanning/ai-vault-workspace-scope-root'

/** The workspace fields that decide ownership; folder workspaces pass their folder row. */
export type AiVaultSessionOwnerWorkspace = Pick<
  Worktree,
  'id' | 'path' | 'repoId' | 'displayName'
> &
  Partial<
    Pick<
      Worktree,
      'hostId' | 'isArchived' | 'priorWorktreeIds' | 'linkedSessionPaths' | 'taskFolderRoot'
    >
  > & {
    /** Set when the folder also holds unrelated work, such as home: its sub-folders are not owned. */
    exactPathOnly?: boolean
  }

export type AiVaultSessionOwnerRepo = {
  id: string
  connectionId?: string | null
  executionHostId?: string | null
}

export type AiVaultWorktreeCandidate = {
  worktree: AiVaultSessionOwnerWorkspace
  path: string
  hostId: ExecutionHostId
  status: 'active' | 'archived'
  source: 'current-path' | 'prior-path'
  // Precomputed so a 500-session scan doesn't re-normalize ~500 roots per session.
  ownsNormalizedCwd: (normalizedCwd: string) => boolean
  normalizedPathLength: number
  normalizedPath: string
  isFolder: boolean
}

export function buildAiVaultWorktreeCandidates(
  worktrees: readonly AiVaultSessionOwnerWorkspace[],
  repos: readonly AiVaultSessionOwnerRepo[]
): AiVaultWorktreeCandidate[] {
  const candidates: AiVaultWorktreeCandidate[] = []
  const repoById = new Map(repos.map((repo) => [repo.id, repo]))
  for (const worktree of worktrees) {
    const repo = repoById.get(worktree.repoId)
    const hostId =
      normalizeExecutionHostId(worktree.hostId) ??
      (repo ? getRepoExecutionHostId(repo) : LOCAL_EXECUTION_HOST_ID)
    const root = aiVaultWorkspaceScopeRoot(worktree)
    if (hasUsablePath(root)) {
      candidates.push(...makeWorktreeCandidates(worktree, root, hostId, 'current-path'))
    }
    for (const priorPath of aiVaultPriorWorktreePaths(worktree)) {
      candidates.push(...makeWorktreeCandidates(worktree, priorPath, hostId, 'prior-path'))
    }
  }
  return candidates
}

function makeWorktreeCandidates(
  worktree: AiVaultSessionOwnerWorkspace,
  path: string,
  hostId: ExecutionHostId,
  source: AiVaultWorktreeCandidate['source']
): AiVaultWorktreeCandidate[] {
  // A WSL UNC root also owns sessions recorded under its Linux-native cwd.
  const wslPath = parseWslUncPath(path)
  const cwdPaths = wslPath ? [path, wslPath.linuxPath] : [path]
  return cwdPaths.map((cwdPath): AiVaultWorktreeCandidate => {
    const normalizedPath = normalizeRuntimePathForComparison(cwdPath)
    return {
      worktree,
      path,
      hostId,
      status: worktree.isArchived ? 'archived' : 'active',
      source,
      ownsNormalizedCwd: worktree.exactPathOnly
        ? (normalizedCwd) => normalizedCwd === normalizedPath
        : createNormalizedPathInsideOrEqualMatcher(cwdPath),
      normalizedPath,
      isFolder: parseWorkspaceKey(worktree.id)?.type === 'folder',
      normalizedPathLength: normalizeRuntimePathForComparison(path).length
    }
  })
}

function hasUsablePath(pathValue: string): boolean {
  const trimmed = pathValue.trim()
  return Boolean(trimmed && isRuntimePathAbsolute(trimmed))
}

export function compareAiVaultWorktreeCandidates(
  left: AiVaultWorktreeCandidate,
  right: AiVaultWorktreeCandidate
): number {
  const lengthDifference = right.normalizedPathLength - left.normalizedPathLength
  if (lengthDifference !== 0) {
    return lengthDifference
  }
  if (left.source === right.source) {
    return 0
  }
  return left.source === 'current-path' ? -1 : 1
}

// Git, folder and floating workspaces on one path are not tied: list order already ranks them.
export function liveTiedAiVaultWorktreeIds(
  best: AiVaultWorktreeCandidate,
  matched: readonly AiVaultWorktreeCandidate[]
): string[] {
  const tied = matched.filter(
    (candidate) =>
      !candidate.worktree.isArchived &&
      !isFloatingWorkspaceId(candidate.worktree.id) &&
      candidate.normalizedPath === best.normalizedPath &&
      compareAiVaultWorktreeCandidates(candidate, best) === 0 &&
      candidate.isFolder === best.isFolder
  )
  return [...new Set(tied.map((candidate) => candidate.worktree.id))]
}
