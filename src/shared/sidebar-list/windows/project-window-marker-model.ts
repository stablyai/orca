import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type { Repo } from '../../repository/repo-types'
import {
  projectIdentityOf,
  workspaceIdentityOf,
  type ProjectIdentity
} from '../../window-ownership/window-claims'
import {
  ownerWindowKeyOfWorkspaceIdentity,
  type PoppedProjectWindowEntry,
  type WindowOwnershipLookup
} from '../../window-ownership/window-ownership-lookup'
import { getRepoIdFromWorktreeId } from '../../worktree/id'
import type { Worktree } from '../../worktree/types'
import type { HostSectionRow } from '../hosts/host-section-rows'
import type {
  GroupHeaderRow,
  ProjectWindowMarkerRow,
  ProjectWindowMarkerWorktreeRef
} from '../row-types'

export type ForeignProjectMarkerContext = {
  readonly foreignProjectWindows: readonly PoppedProjectWindowEntry[]
  readonly foreignProjectWindowKeys: ReadonlySet<string>
  readonly foreignProjectById: ReadonlyMap<ProjectIdentity, PoppedProjectWindowEntry>
  readonly worktreeRefsByProjectWindow: ReadonlyMap<string, ProjectWindowMarkerWorktreeRef[]>
  /** The window's worktree refs, narrowed to the entry's project when its window holds several projects. */
  readonly worktreeRefsForEntry: (
    entry: PoppedProjectWindowEntry
  ) => ProjectWindowMarkerWorktreeRef[]
  readonly resolveRepoForHost: (hostId: ExecutionHostId, repoId: string) => Repo | undefined
  readonly buildProjectMarkerRow: (
    entry: PoppedProjectWindowEntry,
    overrides?: {
      readonly repo?: Repo
      readonly label?: string
      readonly projectGroupDepth?: number
      readonly hostContextLabel?: string
    }
  ) => ProjectWindowMarkerRow
  readonly isOwnedByForeignProject: (row: Extract<HostSectionRow, { type: 'item' }>) => boolean
}

export function buildForeignProjectMarkerContext(args: {
  readonly lookup: WindowOwnershipLookup
  readonly thisWindowKey: string
  readonly visibleWorktrees: readonly Worktree[]
  readonly repoMap: ReadonlyMap<string, Repo>
  readonly repos?: readonly Repo[]
  readonly hostLabelById?: ReadonlyMap<string, string>
  readonly includeChildWorkspaceWindows?: boolean
}): ForeignProjectMarkerContext | null {
  const foreignProjectWindows: PoppedProjectWindowEntry[] = []
  const foreignProjectWindowKeys = new Set<string>()
  const foreignProjectById = new Map<ProjectIdentity, PoppedProjectWindowEntry>()
  const multiProjectWindowKeys = new Set<string>()
  for (const entry of args.lookup.orderedProjectWindows) {
    if (entry.windowKey === args.thisWindowKey) {
      continue
    }
    foreignProjectWindows.push(entry)
    if (foreignProjectWindowKeys.has(entry.windowKey)) {
      multiProjectWindowKeys.add(entry.windowKey)
    }
    foreignProjectWindowKeys.add(entry.windowKey)
    foreignProjectById.set(projectIdentityOf(entry.claim.hostId, entry.claim.repoId), entry)
  }
  if (foreignProjectWindows.length === 0) {
    return null
  }

  // LOW 9: in repo mode a child workspace window nested under a popped project folds into that project's marker
  // rather than lingering as a headerless stray row after the collapsed project marker.
  const parentProjectWindowByChildWindowKey = new Map<string, string>()
  if (args.includeChildWorkspaceWindows) {
    for (const entry of args.lookup.snapshot.claims) {
      if (
        entry.parentWindowKey &&
        entry.windowKey !== entry.parentWindowKey &&
        foreignProjectWindowKeys.has(entry.parentWindowKey)
      ) {
        parentProjectWindowByChildWindowKey.set(entry.windowKey, entry.parentWindowKey)
      }
    }
  }
  const resolveForeignProjectWindowKey = (ownerKey: string): string | undefined =>
    foreignProjectWindowKeys.has(ownerKey)
      ? ownerKey
      : parentProjectWindowByChildWindowKey.get(ownerKey)

  const repoByHostAndId = new Map<ProjectIdentity, Repo>()
  const hostCountByRepoId = new Map<string, number>()
  if (args.repos) {
    for (const repo of args.repos) {
      const hostId = getRepoExecutionHostId(repo)
      const key = projectIdentityOf(hostId, repo.id)
      if (!repoByHostAndId.has(key)) {
        repoByHostAndId.set(key, repo)
        hostCountByRepoId.set(repo.id, (hostCountByRepoId.get(repo.id) ?? 0) + 1)
      }
    }
  }
  const resolveRepoForHost = (hostId: ExecutionHostId, repoId: string): Repo | undefined =>
    repoByHostAndId.get(projectIdentityOf(hostId, repoId)) ?? args.repoMap.get(repoId)

  const worktreeRefsByProjectWindow = new Map<string, ProjectWindowMarkerWorktreeRef[]>()
  for (const worktree of args.visibleWorktrees) {
    const repo = args.repoMap.get(worktree.repoId)
    const hostId = getWorktreeExecutionHostId(worktree, repo, LOCAL_EXECUTION_HOST_ID)
    const ownerKey = ownerWindowKeyOfWorkspaceIdentity(
      args.lookup,
      workspaceIdentityOf(hostId, worktree.id)
    )
    const projectWindowKey = resolveForeignProjectWindowKey(ownerKey)
    if (!projectWindowKey) {
      continue
    }
    const list = worktreeRefsByProjectWindow.get(projectWindowKey)
    if (list) {
      list.push({ worktreeId: worktree.id, hostId })
    } else {
      worktreeRefsByProjectWindow.set(projectWindowKey, [{ worktreeId: worktree.id, hostId }])
    }
  }

  const worktreeRefsForEntry = (
    entry: PoppedProjectWindowEntry
  ): ProjectWindowMarkerWorktreeRef[] => {
    const refs = worktreeRefsByProjectWindow.get(entry.windowKey) ?? []
    if (!multiProjectWindowKeys.has(entry.windowKey)) {
      return refs
    }
    return refs.filter(
      (ref) =>
        ref.hostId === entry.claim.hostId &&
        getRepoIdFromWorktreeId(ref.worktreeId) === entry.claim.repoId
    )
  }

  const buildProjectMarkerRow: ForeignProjectMarkerContext['buildProjectMarkerRow'] = (
    entry,
    overrides
  ) => {
    const repo = overrides?.repo ?? resolveRepoForHost(entry.claim.hostId, entry.claim.repoId)
    const label = overrides?.label?.trim() || repo?.displayName?.trim() || entry.claim.repoId
    const isMultiHostRepo = (hostCountByRepoId.get(entry.claim.repoId) ?? 0) > 1
    const hostContextLabel =
      overrides?.hostContextLabel ??
      (isMultiHostRepo ? args.hostLabelById?.get(entry.claim.hostId) : undefined)
    return {
      type: 'project-window-marker',
      key: multiProjectWindowKeys.has(entry.windowKey)
        ? `project-window:${entry.windowKey}:${projectIdentityOf(entry.claim.hostId, entry.claim.repoId)}`
        : `project-window:${entry.windowKey}`,
      windowKey: entry.windowKey,
      windowNumber: entry.windowNumber,
      hostId: entry.claim.hostId,
      repoId: entry.claim.repoId,
      repo,
      label,
      ...(overrides?.projectGroupDepth !== undefined
        ? { projectGroupDepth: overrides.projectGroupDepth }
        : {}),
      ...(hostContextLabel ? { hostContextLabel } : {}),
      worktreeRefs: worktreeRefsForEntry(entry)
    }
  }

  const isOwnedByForeignProject = (row: Extract<HostSectionRow, { type: 'item' }>): boolean => {
    const hostId = getWorktreeExecutionHostId(row.worktree, row.repo, LOCAL_EXECUTION_HOST_ID)
    const ownerKey = ownerWindowKeyOfWorkspaceIdentity(
      args.lookup,
      workspaceIdentityOf(hostId, row.worktree.id)
    )
    return resolveForeignProjectWindowKey(ownerKey) !== undefined
  }

  return {
    foreignProjectWindows,
    foreignProjectWindowKeys,
    foreignProjectById,
    worktreeRefsByProjectWindow,
    worktreeRefsForEntry,
    resolveRepoForHost,
    buildProjectMarkerRow,
    isOwnedByForeignProject
  }
}

function isProjectGroupContainerHeader(row: HostSectionRow): row is GroupHeaderRow {
  return row.type === 'header' && row.projectGroup !== undefined && row.repo === undefined
}

/** Drop project-group headers left with no visible descendants after W23 filtering hides popped-out projects. */
export function pruneEmptyProjectGroupHeaders(
  rows: HostSectionRow[],
  collapsedGroups?: ReadonlySet<string>
): HostSectionRow[] {
  const keep = Array.from({ length: rows.length }, () => true)
  const stack: { index: number; depth: number; hasContent: boolean }[] = []

  const closeDeeperThan = (minDepth: number): void => {
    while (stack.length > 0 && (stack.at(-1)?.depth ?? -1) >= minDepth) {
      const top = stack.pop()
      if (!top) {
        break
      }
      if (!top.hasContent) {
        keep[top.index] = false
      } else {
        const parent = stack.at(-1)
        if (parent) {
          parent.hasContent = true
        }
      }
    }
  }

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    if (row.type === 'host-header') {
      closeDeeperThan(0)
      continue
    }
    if (isProjectGroupContainerHeader(row)) {
      const depth = row.projectGroupDepth ?? 0
      closeDeeperThan(depth)
      const isCollapsed = collapsedGroups?.has(row.collapseKey ?? row.key) === true
      stack.push({ index: i, depth, hasContent: isCollapsed && row.count > 0 })
      continue
    }
    const parent = stack.at(-1)
    if (parent) {
      parent.hasContent = true
    }
  }
  closeDeeperThan(0)

  let dropped = false
  for (let i = 0; i < keep.length; i += 1) {
    if (!keep[i]) {
      dropped = true
      break
    }
  }
  return dropped ? rows.filter((_, index) => keep[index]) : rows
}

/** Recompute a collapsed flat lane header's count and host-scoped IDs after dropping foreign-project rows (LOW 10). */
export function filterCollapsedFlatLaneHeader(
  header: GroupHeaderRow,
  lookup: WindowOwnershipLookup,
  foreignProjectWindowKeys: ReadonlySet<string>
): GroupHeaderRow | null {
  if (header.hostWorktreeIds && header.hostWorktreeIds.size > 0) {
    const nextHostWorktreeIds = new Map<ExecutionHostId, readonly string[]>()
    const nextHostWorktreeCounts = new Map<ExecutionHostId, number>()
    const remainingIds: string[] = []
    let removedCount = 0
    for (const [hostId, ids] of header.hostWorktreeIds) {
      const keptForHost: string[] = []
      let removedForHost = 0
      for (const worktreeId of ids) {
        const ownerKey = ownerWindowKeyOfWorkspaceIdentity(
          lookup,
          workspaceIdentityOf(hostId, worktreeId)
        )
        if (foreignProjectWindowKeys.has(ownerKey)) {
          removedCount += 1
          removedForHost += 1
        } else {
          keptForHost.push(worktreeId)
          remainingIds.push(worktreeId)
        }
      }
      // Preserve folder workspaces included in the original per-host count (Nit 5).
      const prevHostCount = header.hostWorktreeCounts?.get(hostId) ?? ids.length
      const nextHostCount = Math.max(0, prevHostCount - removedForHost)
      if (nextHostCount > 0 || keptForHost.length > 0) {
        nextHostWorktreeIds.set(hostId, keptForHost)
        nextHostWorktreeCounts.set(hostId, nextHostCount)
      }
    }
    const nextCount = Math.max(0, header.count - removedCount)
    if (nextCount <= 0) {
      return null
    }
    return {
      ...header,
      count: nextCount,
      ...(header.worktreeIds ? { worktreeIds: remainingIds } : {}),
      hostWorktreeIds: nextHostWorktreeIds,
      ...(header.hostWorktreeCounts ? { hostWorktreeCounts: nextHostWorktreeCounts } : {})
    }
  }
  const remainingIds = header.worktreeIds?.filter((worktreeId) => {
    const hostId = header.hostId ?? LOCAL_EXECUTION_HOST_ID
    const ownerKey = ownerWindowKeyOfWorkspaceIdentity(
      lookup,
      workspaceIdentityOf(hostId, worktreeId)
    )
    return !foreignProjectWindowKeys.has(ownerKey)
  })
  const removedCount =
    header.worktreeIds && remainingIds ? header.worktreeIds.length - remainingIds.length : 0
  const nextCount = Math.max(0, header.count - removedCount)
  if (nextCount <= 0) {
    return null
  }
  return {
    ...header,
    count: nextCount,
    ...(remainingIds ? { worktreeIds: remainingIds } : {})
  }
}
