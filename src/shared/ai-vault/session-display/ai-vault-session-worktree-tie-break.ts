// Equal-path ownership ties absorb every session into the first-listed workspace; the active workspace breaks them.

import {
  normalizeRuntimePathForComparison,
  normalizeRuntimePathSeparators
} from '../../file-access/cross-platform-path'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import { aiVaultWorkspaceScopeRoot } from '../scanning/ai-vault-workspace-scope-root'
import type { AiVaultSession } from '../contracts/ai-vault-types'
import type {
  AiVaultSessionOwnerRepo,
  AiVaultSessionOwnerWorkspace,
  AiVaultSessionWorktreeInfo
} from './ai-vault-session-worktree'

export function aiVaultWorktreeCompactPath(pathValue: string): string {
  const parts = normalizeRuntimePathSeparators(pathValue).split('/').filter(Boolean)
  if (parts.length >= 2) {
    return parts.slice(-2).join('/')
  }
  return parts[0] ?? pathValue
}

/** One rule for every ownership decision: workspace host first, then its repo, then local. */
export function resolveAiVaultOwnerWorkspaceHostId(
  workspace: AiVaultSessionOwnerWorkspace,
  repo: AiVaultSessionOwnerRepo | undefined
): ExecutionHostId {
  return (
    normalizeExecutionHostId(workspace.hostId) ??
    (repo ? getRepoExecutionHostId(repo) : LOCAL_EXECUTION_HOST_ID)
  )
}

/** When the active workspace ties for the same path, the user's own context is the only signal left.
 *  A recorded structured-session owner is exact, never a guess, so it is never overridden. Equal
 *  path strings on different hosts are not a tie: the host gate would reject the resume anyway. */
export function preferActiveWorktreeOnTiedOwnership(args: {
  session: Pick<AiVaultSession, 'structuredSession' | 'executionHostId'>
  worktreeInfo: AiVaultSessionWorktreeInfo | null
  activeWorktreeId: string | null
  ownerWorkspaces: readonly AiVaultSessionOwnerWorkspace[]
  repos?: readonly AiVaultSessionOwnerRepo[]
}): AiVaultSessionWorktreeInfo | null {
  const { worktreeInfo, activeWorktreeId } = args
  if (
    !worktreeInfo?.worktreeId ||
    !activeWorktreeId ||
    worktreeInfo.worktreeId === activeWorktreeId ||
    worktreeInfo.status === 'archived' ||
    worktreeInfo.status === 'unavailable'
  ) {
    return worktreeInfo
  }
  if (args.session.structuredSession?.workspaceId === worktreeInfo.worktreeId) {
    return worktreeInfo
  }
  const active = args.ownerWorkspaces.find(
    (workspace) => workspace.id === activeWorktreeId && !workspace.isArchived
  )
  if (!active) {
    return worktreeInfo
  }
  const sessionHostId = normalizeExecutionHostId(args.session.executionHostId)
  if (sessionHostId) {
    const activeHostId = resolveAiVaultOwnerWorkspaceHostId(
      active,
      args.repos?.find((repo) => repo.id === active.repoId)
    )
    if (activeHostId !== sessionHostId) {
      return worktreeInfo
    }
  }
  // Inside one cwd match, equal-length candidate paths are the same path; equality here means a tie.
  const activeRoot = aiVaultWorkspaceScopeRoot(active)
  if (
    normalizeRuntimePathForComparison(activeRoot) !==
    normalizeRuntimePathForComparison(worktreeInfo.path)
  ) {
    return worktreeInfo
  }
  return {
    status: 'current',
    label: active.displayName || aiVaultWorktreeCompactPath(activeRoot),
    path: activeRoot,
    worktreeId: active.id
  }
}
