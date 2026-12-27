import {
  normalizeClaudeAccountBinding,
  type ClaudeAccountBinding
} from '#shared/agent-accounts/claude/claude-account-binding'
import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { Repo } from '#shared/repository/repo-types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { splitWorktreeId } from '#shared/worktree/id'

type HostFields = 'connectionId' | 'executionHostId'

export type ClaudeWorkspaceBindingLookup = {
  getRepo: (
    repoId: string
  ) => Pick<Repo, 'claudeAccount' | 'projectGroupId' | HostFields> | undefined
  getFolderWorkspace: (
    id: string
  ) => Pick<FolderWorkspace, 'claudeAccount' | 'projectGroupId' | HostFields> | undefined
  getWorktree?: (id: string) => Pick<WorktreeMeta, 'claudeAccount' | 'hostId'> | undefined
  getProjectGroups: () => readonly Pick<
    ProjectGroup,
    'id' | 'parentGroupId' | 'claudeAccount' | HostFields
  >[]
}

function groupBinding(
  groupId: string | null | undefined,
  hostId: ExecutionHostId,
  lookup: ClaudeWorkspaceBindingLookup
): ClaudeAccountBinding | null {
  // Why by host: group ids repeat across hosts, and another host's group must not bind this one.
  const groups = new Map(
    lookup
      .getProjectGroups()
      .filter((group) => getRepoExecutionHostId(group) === hostId)
      .map((group) => [group.id, group])
  )
  const seen = new Set<string>()
  // Why the seen set: a corrupt parent chain must not loop forever.
  for (let id = groupId ?? null; id && !seen.has(id); id = groups.get(id)?.parentGroupId ?? null) {
    seen.add(id)
    const binding = normalizeClaudeAccountBinding(groups.get(id)?.claudeAccount)
    if (binding) {
      return binding
    }
  }
  return null
}

/** The project's own binding, else the nearest group's; null follows the account selection. */
export function claudeAccountBindingForWorkspace(
  workspaceId: string | undefined,
  lookup: ClaudeWorkspaceBindingLookup | undefined
): ClaudeAccountBinding | null {
  if (!workspaceId || !lookup) {
    return null
  }
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    const folder = lookup.getFolderWorkspace(scope.folderWorkspaceId)
    return folder
      ? (normalizeClaudeAccountBinding(folder.claudeAccount) ??
          groupBinding(folder.projectGroupId, getRepoExecutionHostId(folder), lookup))
      : null
  }
  const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : workspaceId
  const repoId = splitWorktreeId(worktreeId)?.repoId
  const repo = repoId ? lookup.getRepo(repoId) : undefined
  if (!repo) {
    return null
  }
  const worktree = lookup.getWorktree?.(worktreeId)
  const worktreeBinding =
    worktree && (!worktree.hostId || worktree.hostId === getRepoExecutionHostId(repo))
      ? normalizeClaudeAccountBinding(worktree.claudeAccount)
      : null
  return (
    worktreeBinding ??
    normalizeClaudeAccountBinding(repo.claudeAccount) ??
    groupBinding(repo.projectGroupId, getRepoExecutionHostId(repo), lookup)
  )
}
