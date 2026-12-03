import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId,
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'
import type { FolderWorkspace } from '../folder-workspaces/folder-workspace-types'
import { folderWorkspaceToWorktree } from '../folder-workspaces/folder-workspace-worktree'
import type { Repo } from '../repository/repo-types'
import {
  projectOfWorkspaceRow,
  resolveLineageRootsFromParents
} from '../window-ownership/project-membership-roots'
import { workspaceIdentityOf } from '../window-ownership/window-claims'
import type { WorkspaceRowFilters } from '../workspace-view/workspace-row-filters'
import { getWorktreeHostIdentity } from '../worktree/host-qualified-identity'
import type { WorktreeLineage } from '../worktree/lineage-types'
import type { Worktree } from '../worktree/types'
import type { HostSectionRow } from './hosts/host-section-rows'
import {
  getSidebarLineageParentsByIdentity,
  type SidebarLineageParentIdentities
} from './lineage/worktree-lineage-projection'
import type { RepoOfWorktree, Row } from './row-types'
import { ALL_GROUP_KEY, isProjectSectionGroupKey } from './sections/group-keys'

export type ProjectWindowScope =
  | { readonly kind: 'pending' }
  | { readonly kind: 'project'; readonly hostId: ExecutionHostId; readonly repoId: string }

/**
 * Resolve every workspace belonging to a project window using O1's unfiltered lineage-root rule (§3b rule 1):
 * a workspace belongs iff its topmost ancestor in the unfiltered lineage graph is a worktree in (hostId, repoId).
 */
export function resolveProjectWindowMemberIdentities(args: {
  readonly scope: ProjectWindowScope
  readonly worktrees: readonly Worktree[]
  readonly folderWorkspaces: readonly FolderWorkspace[]
  readonly lineageById: Readonly<Record<string, WorktreeLineage>>
  readonly lineageParentIdentities?: SidebarLineageParentIdentities
  readonly repoOf: RepoOfWorktree
  readonly defaultHostId: ExecutionHostId
}): ReadonlySet<string> {
  if (args.scope.kind === 'pending') {
    return new Set()
  }
  const { hostId: targetHostId, repoId: targetRepoId } = args.scope
  const rowsByIdentity = new Map<string, Worktree>()
  const originalIdentityByLookupKey = new Map<string, string>()

  for (const worktree of args.worktrees) {
    const resolvedHostId = getWorktreeExecutionHostId(
      worktree,
      args.repoOf(worktree),
      args.defaultHostId
    )
    const normalizedRow =
      worktree.hostId === resolvedHostId ? worktree : { ...worktree, hostId: resolvedHostId }
    const normalizedKey = getWorktreeHostIdentity(normalizedRow)
    rowsByIdentity.set(normalizedKey, normalizedRow)
    originalIdentityByLookupKey.set(normalizedKey, getWorktreeHostIdentity(worktree))
  }

  for (const folder of args.folderWorkspaces) {
    const folderRow = folderWorkspaceToWorktree(folder)
    const folderKey = getWorktreeHostIdentity(folderRow)
    if (!rowsByIdentity.has(folderKey)) {
      rowsByIdentity.set(folderKey, folderRow)
    }
  }

  if (rowsByIdentity.size === 0) {
    return new Set()
  }

  const parentByIdentity = getSidebarLineageParentsByIdentity(
    args.lineageById,
    rowsByIdentity,
    args.lineageParentIdentities
  )
  const rootsByIdentity = resolveLineageRootsFromParents(rowsByIdentity, parentByIdentity)

  const members = new Set<string>()
  for (const [lookupKey, normalizedRow] of rowsByIdentity) {
    const originalKey = originalIdentityByLookupKey.get(lookupKey)
    if (!originalKey) {
      continue
    }
    const routableHost = parseRoutableExecutionHostId(normalizedRow.hostId)
    const rootRow =
      (routableHost
        ? rootsByIdentity.get(workspaceIdentityOf(routableHost.id, normalizedRow.id))
        : undefined) ?? normalizedRow
    const rootProject = projectOfWorkspaceRow(rootRow)
    if (
      rootProject !== null &&
      rootProject.hostId === targetHostId &&
      rootProject.repoId === targetRepoId
    ) {
      members.add(originalKey)
    }
  }
  return members
}

/** Fixed project scope replaces main's repo and host filters while keeping row-level filters (W23). */
export function withoutProjectAndHostFilters(filters: WorkspaceRowFilters): WorkspaceRowFilters {
  return {
    ...filters,
    filterRepoIds: [],
    visibleHostIds: null
  }
}

/** Keep only non-project/non-host collapse keys so a collapsed repo in main cannot hide a project window's list. */
export function filterCollapsedGroupsForProjectWindow(
  collapsedGroups: ReadonlySet<string>
): Set<string> {
  const next = new Set<string>()
  for (const key of collapsedGroups) {
    if (isProjectSectionGroupKey(key) || key.startsWith('host:') || key === ALL_GROUP_KEY) {
      continue
    }
    next.add(key)
  }
  return next
}

/** Omit redundant project/host section headers in a single-project window and keep cross-project badges visible. */
export function filterRowsForProjectWindow<TRow extends Row | HostSectionRow>(
  rows: readonly TRow[],
  scope: ProjectWindowScope
): TRow[] {
  if (scope.kind === 'pending') {
    return []
  }
  const filtered: TRow[] = []
  for (const row of rows) {
    if (row.type === 'host-header') {
      continue
    }
    if (row.type === 'header' && (row.repo !== undefined || row.key === ALL_GROUP_KEY)) {
      continue
    }
    if (row.type === 'item' && row.worktree.repoId !== scope.repoId && !row.showProjectName) {
      filtered.push({ ...row, showProjectName: true })
      continue
    }
    filtered.push(row)
  }
  return filtered
}

/** Scope repo-keyed notice maps to the single (hostId, repoId) claimed by a project window. */
export function filterRepoCandidateMapForProjectWindow<T extends { readonly repo: Repo }>(
  map: ReadonlyMap<string, T> | undefined,
  scope: ProjectWindowScope | undefined
): ReadonlyMap<string, T> {
  if (!map) {
    return new Map()
  }
  if (!scope) {
    return map
  }
  if (scope.kind === 'pending') {
    return new Map()
  }
  const next = new Map<string, T>()
  for (const [repoId, candidate] of map) {
    if (repoId === scope.repoId && getRepoExecutionHostId(candidate.repo) === scope.hostId) {
      next.set(repoId, candidate)
    }
  }
  return next
}

/** Filter repos to the exact (hostId, repoId) claimed by a project window. */
export function filterReposForProjectWindow(
  repos: readonly Repo[],
  scope: ProjectWindowScope
): Repo[] {
  if (scope.kind === 'pending') {
    return []
  }
  return repos.filter(
    (repo) => repo.id === scope.repoId && getRepoExecutionHostId(repo) === scope.hostId
  )
}

/** Scope worktrees, ancestors, filters, and forced IDs for a project-window sidebar feed. */
export function scopeWorktreesForProjectWindow(args: {
  readonly scope: ProjectWindowScope | undefined
  readonly allWorktrees: readonly Worktree[]
  readonly ancestorByIdentity: ReadonlyMap<string, Worktree>
  readonly folderWorkspaces: readonly FolderWorkspace[]
  readonly lineageById: Readonly<Record<string, WorktreeLineage>>
  readonly lineageParentIdentities?: SidebarLineageParentIdentities
  readonly repoOf: RepoOfWorktree
  readonly defaultHostId: ExecutionHostId
  readonly filters: WorkspaceRowFilters
  readonly forcedVisibleWorktreeIds?: readonly string[]
}): {
  readonly scopedWorktrees: readonly Worktree[]
  readonly scopedAncestorByIdentity: ReadonlyMap<string, Worktree>
  readonly effectiveFilters: WorkspaceRowFilters
  readonly forcedVisibleWorktreeIds?: readonly string[]
} {
  const { scope, allWorktrees, ancestorByIdentity, filters, forcedVisibleWorktreeIds } = args
  if (!scope) {
    return {
      scopedWorktrees: allWorktrees,
      scopedAncestorByIdentity: ancestorByIdentity,
      effectiveFilters: filters,
      forcedVisibleWorktreeIds
    }
  }
  const memberIdentities = resolveProjectWindowMemberIdentities({
    scope,
    worktrees: allWorktrees,
    folderWorkspaces: args.folderWorkspaces,
    lineageById: args.lineageById,
    lineageParentIdentities: args.lineageParentIdentities,
    repoOf: args.repoOf,
    defaultHostId: args.defaultHostId
  })
  const scopedWorktrees = allWorktrees.filter((worktree) =>
    memberIdentities.has(getWorktreeHostIdentity(worktree))
  )
  const scopedAncestorByIdentity = new Map<string, Worktree>()
  for (const [identity, row] of ancestorByIdentity) {
    if (memberIdentities.has(identity)) {
      scopedAncestorByIdentity.set(identity, row)
    }
  }
  return {
    scopedWorktrees,
    scopedAncestorByIdentity,
    effectiveFilters: withoutProjectAndHostFilters(filters),
    forcedVisibleWorktreeIds: forcedVisibleWorktreeIds?.filter((id) =>
      scopedWorktrees.some((worktree) => worktree.id === id)
    )
  }
}
