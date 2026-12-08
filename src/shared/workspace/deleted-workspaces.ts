import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../folder-workspaces/folder-workspace-host-id'
import type { FolderWorkspace } from '../folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../project/groups/project-group-types'
import { isFolderRepo } from '../repository/repo-kind'
import type { Repo } from '../repository/repo-types'
import type { Worktree } from '../worktree/types'

export const DELETED_WORKSPACES_LIMIT_OPTIONS = [10, 20, 30, 50, 100] as const
export type DeletedWorkspacesLimit = (typeof DELETED_WORKSPACES_LIMIT_OPTIONS)[number]
export const DEFAULT_DELETED_WORKSPACES_LIMIT: DeletedWorkspacesLimit = 50
export const MAX_DELETED_WORKSPACES = DEFAULT_DELETED_WORKSPACES_LIMIT

export function resolveDeletedWorkspacesLimit(value: unknown): DeletedWorkspacesLimit {
  if (
    typeof value === 'number' &&
    (DELETED_WORKSPACES_LIMIT_OPTIONS as readonly number[]).includes(value)
  ) {
    return value as DeletedWorkspacesLimit
  }
  return DEFAULT_DELETED_WORKSPACES_LIMIT
}

export type DeletedWorkspaceEntry =
  | {
      kind: 'worktree'
      id: string
      hostId?: ExecutionHostId
      repoId: string
      displayName: string
      projectName: string
      branch: string
      path: string
      deletedAt: number
      isFolder: boolean
    }
  | {
      kind: 'folder'
      id: string
      folderWorkspaceId: string
      hostId?: ExecutionHostId
      projectGroupId: string
      displayName: string
      projectName: string
      branch: string
      path: string
      deletedAt: number
      isFolder: true
    }

export function isSoftDeletedWorkspace(row: {
  isArchived?: boolean
  deletedAt?: number | null
}): boolean {
  return (
    row.isArchived === true && typeof row.deletedAt === 'number' && Number.isFinite(row.deletedAt)
  )
}

export function collectDeletedWorkspaceEntries(args: {
  worktrees: readonly Worktree[]
  repos: readonly Repo[]
  folderWorkspaces: readonly FolderWorkspace[]
  projectGroups: readonly ProjectGroup[]
}): DeletedWorkspaceEntry[] {
  const repoByHostAndId = new Map<string, Repo>()
  const repoById = new Map<string, Repo>()
  for (const repo of args.repos) {
    repoByHostAndId.set(`${getRepoExecutionHostId(repo)}|${repo.id}`, repo)
    if (!repoById.has(repo.id)) {
      repoById.set(repo.id, repo)
    }
  }
  const groupByHostAndId = new Map<string, ProjectGroup>()
  const groupById = new Map<string, ProjectGroup>()
  for (const group of args.projectGroups) {
    groupByHostAndId.set(`${getRepoExecutionHostId(group)}|${group.id}`, group)
    if (!groupById.has(group.id)) {
      groupById.set(group.id, group)
    }
  }
  const seen = new Set<string>()
  const entries: DeletedWorkspaceEntry[] = []

  for (const worktree of args.worktrees) {
    if (!isSoftDeletedWorkspace(worktree) || worktree.isMainWorktree) {
      continue
    }
    const dedupeKey = `${worktree.hostId ?? LOCAL_EXECUTION_HOST_ID}|${worktree.id}`
    if (seen.has(dedupeKey)) {
      continue
    }
    seen.add(dedupeKey)
    const repo =
      (worktree.hostId
        ? repoByHostAndId.get(`${worktree.hostId}|${worktree.repoId}`)
        : undefined) ?? repoById.get(worktree.repoId)
    entries.push({
      kind: 'worktree',
      id: worktree.id,
      ...(worktree.hostId ? { hostId: worktree.hostId } : {}),
      repoId: worktree.repoId,
      displayName: worktree.displayName || worktree.branch || worktree.path,
      projectName: repo?.displayName ?? '',
      branch: worktree.branch,
      path: worktree.path,
      deletedAt: worktree.deletedAt!,
      isFolder: repo ? isFolderRepo(repo) : false
    })
  }

  for (const folder of args.folderWorkspaces) {
    if (!isSoftDeletedWorkspace(folder)) {
      continue
    }
    const id = `folder:${folder.id}`
    const dedupeKey = `${folder.executionHostId ?? LOCAL_EXECUTION_HOST_ID}|${id}`
    if (seen.has(dedupeKey)) {
      continue
    }
    seen.add(dedupeKey)
    const folderHostId = getFolderWorkspaceHostId(folder, args.projectGroups)
    const group =
      groupByHostAndId.get(`${folderHostId}|${folder.projectGroupId}`) ??
      groupById.get(folder.projectGroupId)
    entries.push({
      kind: 'folder',
      id,
      folderWorkspaceId: folder.id,
      ...(folder.executionHostId ? { hostId: folder.executionHostId } : {}),
      projectGroupId: folder.projectGroupId,
      displayName: folder.name,
      projectName: group?.name ?? '',
      branch: '',
      path: folder.folderPath,
      deletedAt: folder.deletedAt!,
      isFolder: true
    })
  }

  entries.sort((left, right) => right.deletedAt - left.deletedAt || left.id.localeCompare(right.id))
  return entries
}

/** Returns entries past the retention cap in oldest-first order for FIFO permanent eviction. */
export function selectOverflowDeletedWorkspaces(
  entries: readonly DeletedWorkspaceEntry[],
  limit: number = MAX_DELETED_WORKSPACES
): DeletedWorkspaceEntry[] {
  if (entries.length <= limit) {
    return []
  }
  const sortedNewestFirst = [...entries].sort(
    (left, right) => right.deletedAt - left.deletedAt || left.id.localeCompare(right.id)
  )
  return sortedNewestFirst.slice(limit).toReversed()
}
