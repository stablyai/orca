import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../execution-host/execution-host'
import {
  isRuntimePathAbsolute,
  normalizeRuntimePathForComparison
} from '../../file-access/cross-platform-path'
import { worktreeIdsEqual } from '../../worktree/id'
import type { Worktree } from '../../worktree/types'
import type { AiVaultListArgs, AiVaultSession } from '../contracts/ai-vault-types'
import { aiVaultSessionInScope } from '../scanning/ai-vault-scope-cwd-match'
import { aiVaultWorkspaceScopeRoot } from '../scanning/ai-vault-workspace-scope-root'

/** Workspace identity and prior checkouts used to enforce Workspace-scope ownership. */
export type AiVaultWorkspaceScopeOwner = {
  worktreeId: string
  priorWorktreeIds?: readonly string[]
  /** True when another live workspace on the same host shares this directory; external sessions stay in Project scope. */
  sharesPath?: boolean
}

export function aiVaultWorkspaceScopeListArgs(
  owner: AiVaultWorkspaceScopeOwner | null | undefined
): Pick<
  AiVaultListArgs,
  'scopeWorkspaceId' | 'scopeWorkspacePriorIds' | 'scopeWorkspaceSharesPath'
> {
  if (!owner?.worktreeId) {
    return {}
  }
  return {
    scopeWorkspaceId: owner.worktreeId,
    ...(owner.priorWorktreeIds?.length ? { scopeWorkspacePriorIds: owner.priorWorktreeIds } : {}),
    ...(owner.sharesPath ? { scopeWorkspaceSharesPath: true } : {})
  }
}

export type AiVaultWorkspaceScopeParticipant = Pick<Worktree, 'id' | 'path'> &
  Partial<Pick<Worktree, 'taskFolderRoot' | 'hostId' | 'isArchived' | 'priorWorktreeIds'>>

function normalizedScopeRoot(
  worktree: Pick<AiVaultWorkspaceScopeParticipant, 'path' | 'taskFolderRoot'>
): string | null {
  const root = aiVaultWorkspaceScopeRoot({
    path: worktree.path,
    taskFolderRoot: worktree.taskFolderRoot
  }).trim()
  return root && isRuntimePathAbsolute(root) ? normalizeRuntimePathForComparison(root) : null
}

function normalizedHostId(worktree: Pick<AiVaultWorkspaceScopeParticipant, 'hostId'>): string {
  return normalizeExecutionHostId(worktree.hostId) ?? LOCAL_EXECUTION_HOST_ID
}

/** True when another non-archived workspace on the same execution host owns the exact same scope root. */
export function aiVaultWorkspaceSharesScopePath(
  activeWorktree: AiVaultWorkspaceScopeParticipant | null | undefined,
  liveWorktrees: readonly AiVaultWorkspaceScopeParticipant[]
): boolean {
  if (!activeWorktree) {
    return false
  }
  const activeRoot = normalizedScopeRoot(activeWorktree)
  if (!activeRoot) {
    return false
  }
  const activeHostId = normalizedHostId(activeWorktree)
  return liveWorktrees.some(
    (candidate) =>
      !candidate.isArchived &&
      !worktreeIdsEqual(candidate.id, activeWorktree.id) &&
      normalizedHostId(candidate) === activeHostId &&
      normalizedScopeRoot(candidate) === activeRoot
  )
}

/** Build the Workspace-scope owner descriptor for `activeWorktree`, excluding prior IDs now reclaimed by live peers. */
export function deriveAiVaultWorkspaceScopeOwner(
  activeWorktree: AiVaultWorkspaceScopeParticipant | null | undefined,
  liveWorktrees: readonly AiVaultWorkspaceScopeParticipant[] = []
): AiVaultWorkspaceScopeOwner | null {
  if (!activeWorktree?.id) {
    return null
  }
  const claimedIds = liveWorktrees
    .filter((candidate) => !worktreeIdsEqual(candidate.id, activeWorktree.id))
    .map((candidate) => candidate.id)
  const priorWorktreeIds = (activeWorktree.priorWorktreeIds ?? []).filter(
    (priorId) => !claimedIds.some((liveId) => worktreeIdsEqual(liveId, priorId))
  )
  const sharesPath = aiVaultWorkspaceSharesScopePath(activeWorktree, liveWorktrees)
  return {
    worktreeId: activeWorktree.id,
    ...(priorWorktreeIds.length > 0 ? { priorWorktreeIds } : {}),
    ...(sharesPath ? { sharesPath: true } : {})
  }
}

export function aiVaultWorkspaceOwnerMatchesId(
  owner: Pick<AiVaultWorkspaceScopeOwner, 'worktreeId' | 'priorWorktreeIds'>,
  workspaceId: string
): boolean {
  return (
    worktreeIdsEqual(workspaceId, owner.worktreeId) ||
    (owner.priorWorktreeIds?.some((priorId) => worktreeIdsEqual(workspaceId, priorId)) ?? false)
  )
}

/** Whether `session` belongs to the selected workspace under owner-aware Workspace scoping. */
export function aiVaultSessionMatchesWorkspaceScope(
  session: Pick<AiVaultSession, 'cwd' | 'cwdAliases' | 'filePath' | 'structuredSession'>,
  inWorkspaceCwd: (cwd: string | null | undefined, filePath?: string) => boolean,
  owner: AiVaultWorkspaceScopeOwner | null | undefined,
  placedOwnerWorkspaceId?: string | null
): boolean {
  if (owner?.worktreeId) {
    const recordedWorkspaceId = placedOwnerWorkspaceId ?? session.structuredSession?.workspaceId
    if (recordedWorkspaceId) {
      return aiVaultWorkspaceOwnerMatchesId(owner, recordedWorkspaceId)
    }
    if (owner.sharesPath) {
      return false
    }
  }
  return aiVaultSessionInScope(inWorkspaceCwd, session)
}
