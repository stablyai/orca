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
import type { WorkspaceRowFilters } from '../workspace-view/workspace-row-filters'
import type { Worktree } from '../worktree/types'
import type { HostSectionRow } from './hosts/host-section-rows'
import type { RepoOfWorktree, Row } from './row-types'
import { ALL_GROUP_KEY, isProjectSectionGroupKey } from './sections/group-keys'

export type ProjectWindowScope =
  | { readonly kind: 'pending' }
  | {
      readonly kind: 'project'
      readonly windowKey: string
      readonly hostId: ExecutionHostId
      readonly repoId: string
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

/** Scope worktrees, ancestors, filters, and forced IDs for a project-window sidebar from O1's ownership map alone. */
export function scopeWorktreesForProjectWindow(args: {
  readonly scope: ProjectWindowScope | undefined
  readonly allWorktrees: readonly Worktree[]
  readonly ancestorByIdentity?: ReadonlyMap<string, Worktree>
  readonly repoOf: RepoOfWorktree
  readonly defaultHostId: ExecutionHostId
  readonly filters?: WorkspaceRowFilters
  readonly forcedVisibleWorktreeIds?: readonly string[]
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
  const childWindowKeys = childWorkspaceWindowKeysOf(scope.snapshot, scope.windowKey)
  const scopedWorktrees = allWorktrees.filter((worktree) =>
    isWorkspaceInProjectWindow(
      worktreeOwnershipIdentity(worktree, repoOf, defaultHostId),
      scope,
      childWindowKeys
    )
  )
  const scopedAncestorByIdentity = new Map<string, Worktree>()
  if (ancestorByIdentity) {
    for (const [key, row] of ancestorByIdentity) {
      if (
        isWorkspaceInProjectWindow(
          worktreeOwnershipIdentity(row, repoOf, defaultHostId),
          scope,
          childWindowKeys
        )
      ) {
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
    effectiveFilters: filters ? withoutProjectAndHostFilters(filters) : undefined,
    forcedVisibleWorktreeIds: scopedIds
      ? args.forcedVisibleWorktreeIds?.filter((id) => scopedIds.has(id))
      : undefined
  }
}
