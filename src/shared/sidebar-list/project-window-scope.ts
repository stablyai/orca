import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'
import type { Repo } from '../repository/repo-types'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowOwnershipSnapshot,
  type WorkspaceIdentity
} from '../window-ownership/window-claims'
import {
  NO_WORKSPACE_ROW_FILTERS,
  type WorkspaceRowFilters
} from '../workspace-view/workspace-row-filters'
import type { Worktree } from '../worktree/types'
import type { HostSectionRow } from './hosts/host-section-rows'
import {
  collectTabSubtreeIdentities,
  scopeFolderWorkspacesForProjectWindow
} from './project-window-folder-scope'
import type { RepoOfWorktree, Row } from './row-types'
import { ALL_GROUP_KEY, isProjectSectionGroupKey } from './sections/group-keys'

export { scopeFolderWorkspacesForProjectWindow }

export type ScopedRepoTarget = {
  readonly hostId: ExecutionHostId
  readonly repoId: string
}

export type ScopedWorkspaceTarget = {
  readonly hostId: ExecutionHostId
  readonly workspaceKey: string
}

export type ProjectWindowScope =
  | { readonly kind: 'pending' }
  | {
      readonly kind: 'project'
      readonly windowKey: string
      readonly hostId: ExecutionHostId
      readonly repoId: string
      readonly snapshot: WindowOwnershipSnapshot
    }
  | {
      readonly kind: 'workspace' | 'tab'
      readonly windowKey: string
      readonly hostId: ExecutionHostId
      readonly workspaceKey: string
      readonly workspaceKeys?: readonly string[]
      readonly workspaceTargets?: readonly ScopedWorkspaceTarget[]
      readonly repoId: string | null
      readonly repoTargets?: readonly ScopedRepoTarget[]
      readonly snapshot: WindowOwnershipSnapshot
    }

const EMPTY_ANCESTOR_MAP: ReadonlyMap<string, Worktree> = new Map()

/** Collect every secondary workspace window nested under `parentWindowKey` according to O1's snapshot. */
export function childWorkspaceWindowKeysOf(
  snapshot: WindowOwnershipSnapshot,
  parentWindowKey: string
): Set<string> {
  const children = new Set<string>()
  for (const entry of snapshot.claims) {
    if (entry.parentWindowKey === parentWindowKey && entry.windowKey !== parentWindowKey) {
      children.add(entry.windowKey)
    }
  }
  return children
}

/**
 * True when `identity` belongs in `scope` according to O1's snapshot alone:
 * either O1 assigns it directly to this project window (`ownerByWorkspace[identity] === windowKey`)
 * or to a child workspace window nested under this project window (`parentWindowKey === windowKey`).
 */
export function isWorkspaceInProjectWindow(
  identity: WorkspaceIdentity,
  scope: ProjectWindowScope,
  childWindowKeys?: ReadonlySet<string>
): boolean {
  if (scope.kind === 'pending') {
    return false
  }
  const ownerWindowKey = scope.snapshot.ownerByWorkspace[identity] ?? MAIN_WINDOW_KEY
  if (ownerWindowKey === scope.windowKey) {
    return true
  }
  const children = childWindowKeys ?? childWorkspaceWindowKeysOf(scope.snapshot, scope.windowKey)
  return children.has(ownerWindowKey)
}

/** Resolve a worktree row's canonical O1 workspace identity using its resolved execution host. */
export function worktreeOwnershipIdentity(
  worktree: Worktree,
  repoOf: RepoOfWorktree,
  defaultHostId: ExecutionHostId
): WorkspaceIdentity {
  const resolvedHostId = getWorktreeExecutionHostId(worktree, repoOf(worktree), defaultHostId)
  return workspaceIdentityOf(resolvedHostId, worktree.id)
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

function matchesScopedRepoTarget(
  repoId: string,
  hostId: ExecutionHostId,
  scope: Exclude<ProjectWindowScope, { kind: 'pending' }>
): boolean {
  if (scope.kind === 'workspace' && scope.repoTargets && scope.repoTargets.length > 0) {
    return scope.repoTargets.some((t) => t.repoId === repoId && t.hostId === hostId)
  }
  return scope.repoId !== null && repoId === scope.repoId && hostId === scope.hostId
}

/** Omit host/all headers in a scoped window while keeping the compact main-sidebar repo header row. */
export function filterRowsForProjectWindow<TRow extends Row | HostSectionRow>(
  rows: readonly TRow[],
  scope: ProjectWindowScope
): TRow[] {
  if (scope.kind === 'pending') {
    return []
  }
  const singleRepoId =
    scope.kind === 'workspace' && scope.repoTargets && scope.repoTargets.length > 1
      ? null
      : scope.repoId
  const filtered: TRow[] = []
  for (const row of rows) {
    if (row.type === 'host-header') {
      continue
    }
    if (row.type === 'header' && row.key === ALL_GROUP_KEY) {
      continue
    }
    if (
      row.type === 'item' &&
      singleRepoId !== null &&
      row.worktree.repoId !== singleRepoId &&
      !row.showProjectName
    ) {
      filtered.push({ ...row, showProjectName: true })
      continue
    }
    filtered.push(row)
  }
  return filtered
}

/** Scope repo-keyed notice maps to the (hostId, repoId) target(s) claimed by a scoped window. */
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
    if (matchesScopedRepoTarget(repoId, getRepoExecutionHostId(candidate.repo), scope)) {
      next.set(repoId, candidate)
    }
  }
  return next
}

export function isCreationInProjectWindow(
  creation: Pick<Worktree, 'repoId' | 'hostId'>,
  scope?: ProjectWindowScope
): boolean {
  if (scope?.kind !== 'project') {
    return scope?.kind !== 'pending'
  }
  return creation.repoId === scope.repoId && (!creation.hostId || creation.hostId === scope.hostId)
}

/** A detached project has no host sections to correct a same-id header from another host. */
export function projectWindowRepoMap(
  repoMap: Map<string, Repo>,
  repoOf: RepoOfWorktree,
  scope?: ProjectWindowScope
): Map<string, Repo> {
  const repo = scope?.kind === 'project' ? repoOf(scope) : undefined
  return repo && repoMap.get(repo.id) !== repo ? new Map(repoMap).set(repo.id, repo) : repoMap
}

/** Filter repos to the exact (hostId, repoId) target(s) claimed by a scoped window. */
export function filterReposForProjectWindow(
  repos: readonly Repo[],
  scope: ProjectWindowScope
): Repo[] {
  if (scope.kind === 'pending') {
    return []
  }
  return repos.filter((repo) =>
    matchesScopedRepoTarget(repo.id, getRepoExecutionHostId(repo), scope)
  )
}

/** Scope worktrees, ancestors, filters, and forced IDs for a scoped window sidebar (project, workspace, or tab). */
export function scopeWorktreesForProjectWindow(args: {
  readonly scope: ProjectWindowScope | undefined
  readonly allWorktrees: readonly Worktree[]
  readonly ancestorByIdentity?: ReadonlyMap<string, Worktree>
  readonly repoOf: RepoOfWorktree
  readonly defaultHostId: ExecutionHostId
  readonly filters?: WorkspaceRowFilters
  readonly forcedVisibleWorktreeIds?: readonly string[]
  readonly worktreeLineageById?: Readonly<
    Record<string, { readonly parentWorktreeId?: string | null }>
  >
  readonly lineageParentIdentities?: ReadonlyMap<string, string>
}): {
  readonly scopedWorktrees: Worktree[]
  readonly scopedAncestorByIdentity: ReadonlyMap<string, Worktree>
  readonly effectiveFilters?: WorkspaceRowFilters
  readonly forcedVisibleWorktreeIds?: readonly string[]
} {
  const { scope, allWorktrees, ancestorByIdentity, repoOf, defaultHostId, filters } = args
  if (!scope) {
    return {
      scopedWorktrees: [...allWorktrees],
      scopedAncestorByIdentity: ancestorByIdentity ?? EMPTY_ANCESTOR_MAP,
      effectiveFilters: filters,
      forcedVisibleWorktreeIds: args.forcedVisibleWorktreeIds
    }
  }
  if (scope.kind === 'pending') {
    return {
      scopedWorktrees: [],
      scopedAncestorByIdentity: EMPTY_ANCESTOR_MAP,
      effectiveFilters: filters ? withoutProjectAndHostFilters(filters) : undefined,
      forcedVisibleWorktreeIds: args.forcedVisibleWorktreeIds ? [] : undefined
    }
  }
  // Project and lineage-rooted workspace windows scope strictly from O1's ownership map; tab windows scope by workspace lineage.
  const matchesScope =
    scope.kind === 'tab'
      ? (() => {
          const subtreeIdentities = collectTabSubtreeIdentities(
            scope,
            allWorktrees,
            repoOf,
            defaultHostId,
            args.worktreeLineageById,
            args.lineageParentIdentities
          )
          return (worktree: Worktree) => {
            const resolvedHostId = getWorktreeExecutionHostId(
              worktree,
              repoOf(worktree),
              defaultHostId
            )
            return subtreeIdentities.has(workspaceIdentityOf(resolvedHostId, worktree.id))
          }
        })()
      : (() => {
          const childWindowKeys = childWorkspaceWindowKeysOf(scope.snapshot, scope.windowKey)
          return (worktree: Worktree) =>
            isWorkspaceInProjectWindow(
              worktreeOwnershipIdentity(worktree, repoOf, defaultHostId),
              scope,
              childWindowKeys
            )
        })()
  const scopedWorktrees = allWorktrees.filter(matchesScope)
  const scopedAncestorByIdentity = new Map<string, Worktree>()
  if (ancestorByIdentity) {
    for (const [key, row] of ancestorByIdentity) {
      if (matchesScope(row)) {
        scopedAncestorByIdentity.set(key, row)
      }
    }
  }
  const scopedIds = args.forcedVisibleWorktreeIds
    ? new Set(scopedWorktrees.map((worktree) => worktree.id))
    : null
  return {
    scopedWorktrees,
    scopedAncestorByIdentity,
    // Tab windows have no filter bar; inherited row filters must never hide the tab's source workspace.
    effectiveFilters: filters
      ? scope.kind === 'tab'
        ? NO_WORKSPACE_ROW_FILTERS
        : withoutProjectAndHostFilters(filters)
      : undefined,
    forcedVisibleWorktreeIds: scopedIds
      ? args.forcedVisibleWorktreeIds?.filter((id) => scopedIds.has(id))
      : undefined
  }
}
