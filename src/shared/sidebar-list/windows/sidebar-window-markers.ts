import { getRepoExecutionHostId, type ExecutionHostId } from '../../execution-host/execution-host'
import type { Repo } from '../../repository/repo-types'
import {
  MAIN_WINDOW_KEY,
  projectIdentityOf,
  type WindowOwnershipSnapshot
} from '../../window-ownership/window-claims'
import {
  buildWindowOwnershipLookup,
  type PoppedProjectWindowEntry,
  type WindowOwnershipLookup
} from '../../window-ownership/window-ownership-lookup'
import type { Worktree } from '../../worktree/types'
import type { HostSectionRow } from '../hosts/host-section-rows'
import type { GroupHeaderRow, ProjectWindowMarkerRow, WorktreeGroupBy } from '../row-types'
import { OTHER_WINDOWS_GROUP_KEY, PINNED_GROUP_KEY } from '../sections/group-keys'
import {
  buildForeignProjectMarkerContext,
  filterCollapsedFlatLaneHeader,
  pruneEmptyProjectGroupHeaders,
  type ForeignProjectMarkerContext
} from './project-window-marker-model'
import { pruneEmptyHostHeaders, withoutPoppedOutRepoIds } from './popped-out-workspace-filter'

export type SidebarWindowMarkerArgs = {
  readonly rows: HostSectionRow[]
  readonly visibleWorktrees: readonly Worktree[]
  readonly groupBy: WorktreeGroupBy
  readonly thisWindowKey: string
  readonly ownership: WindowOwnershipSnapshot | WindowOwnershipLookup
  readonly repoMap: ReadonlyMap<string, Repo>
  readonly repos?: readonly Repo[]
  readonly hostLabelById?: ReadonlyMap<string, string>
  readonly collapsedGroups?: ReadonlySet<string>
  readonly hasFilters?: boolean
  /** When true, omit popped-out project marker rows and the "In other windows" group. */
  readonly hidePoppedOut?: boolean
}

/**
 * Collapse popped-out projects into single marker rows (repo mode) or an "In other windows" group
 * at the bottom (none / status / PR modes), while keeping popped-out workspaces in place as markers.
 * Runs in O(rows + visibleWorktrees) using O(1) ownerOf lookups per item.
 */
export function applySidebarWindowMarkers(args: SidebarWindowMarkerArgs): HostSectionRow[] {
  if (args.thisWindowKey !== MAIN_WINDOW_KEY) {
    return args.rows
  }
  const lookup =
    'windowNumberByKey' in args.ownership
      ? args.ownership
      : buildWindowOwnershipLookup(args.ownership)
  if (!lookup.hasNonMainOwners) {
    return args.rows
  }

  const hasFilters = args.hasFilters === true
  const hidePoppedOut = args.hidePoppedOut === true
  const context = buildForeignProjectMarkerContext({
    lookup,
    thisWindowKey: args.thisWindowKey,
    visibleWorktrees: args.visibleWorktrees,
    repoMap: args.repoMap,
    repos: args.repos,
    hostLabelById: args.hostLabelById,
    includeChildWorkspaceWindows: args.groupBy === 'repo'
  })
  if (!context) {
    return hidePoppedOut
      ? pruneEmptyHostHeaders(
          args.groupBy === 'repo'
            ? pruneEmptyProjectGroupHeaders(args.rows, args.collapsedGroups)
            : args.rows
        )
      : args.rows
  }
  return args.groupBy === 'repo'
    ? applyRepoModeMarkers(args, context, hasFilters, hidePoppedOut)
    : applyFlatModeMarkers(args, lookup, context, hasFilters, hidePoppedOut)
}

function applyRepoModeMarkers(
  args: SidebarWindowMarkerArgs,
  ctx: ForeignProjectMarkerContext,
  hasFilters: boolean,
  hidePoppedOut: boolean
): HostSectionRow[] {
  const result: HostSectionRow[] = []
  let inPinnedSection = false
  const emittedProjectWindowKeys = new Set<string>()

  for (const row of args.rows) {
    if (row.type === 'host-header') {
      inPinnedSection = false
      result.push(row)
      continue
    }
    if (row.type === 'header') {
      if (row.key === PINNED_GROUP_KEY) {
        inPinnedSection = true
        result.push(row)
        continue
      }
      inPinnedSection = false
      if (!row.repo) {
        result.push(row)
        continue
      }

      const headerHosts: readonly (readonly [ExecutionHostId, Repo])[] =
        row.hostRepos && row.hostRepos.size > 0
          ? [...row.hostRepos.entries()]
          : [[row.hostId ?? getRepoExecutionHostId(row.repo), row.repo]]

      const popped: { entry: PoppedProjectWindowEntry; hostRepo: Repo }[] = []
      const kept: (readonly [ExecutionHostId, Repo])[] = []
      for (const [hostId, hostRepo] of headerHosts) {
        const match = ctx.foreignProjectById.get(projectIdentityOf(hostId, hostRepo.id))
        if (match) {
          popped.push({ entry: match, hostRepo })
        } else {
          kept.push([hostId, hostRepo])
        }
      }

      if (popped.length === 0) {
        result.push(withoutPoppedOutRepoIds(row, ctx.foreignProjectById))
        continue
      }

      if (kept.length > 0) {
        let remainingCount = row.count
        for (const { entry } of popped) {
          const poppedHostCount =
            row.hostWorktreeCounts?.get(entry.claim.hostId) ??
            ctx.worktreeRefsByProjectWindow.get(entry.windowKey)?.length ??
            0
          remainingCount = Math.max(0, remainingCount - poppedHostCount)
        }
        result.push({
          ...withoutPoppedOutRepoIds(row, ctx.foreignProjectById),
          repo: kept[0][1],
          hostId: kept.length === 1 ? kept[0][0] : row.hostId,
          hostRepos: kept.length > 1 ? new Map(kept) : undefined,
          count: remainingCount
        })
      }

      if (!hidePoppedOut) {
        for (const { entry, hostRepo } of popped) {
          if (emittedProjectWindowKeys.has(entry.windowKey)) {
            continue
          }
          const refs = ctx.worktreeRefsByProjectWindow.get(entry.windowKey) ?? []
          if (hasFilters && refs.length === 0) {
            continue
          }
          emittedProjectWindowKeys.add(entry.windowKey)
          result.push(
            ctx.buildProjectMarkerRow(entry, {
              repo: hostRepo,
              label: row.label,
              projectGroupDepth: row.projectGroupDepth,
              hostContextLabel:
                headerHosts.length > 1 ? args.hostLabelById?.get(entry.claim.hostId) : undefined
            })
          )
        }
      }
      continue
    }

    if (row.type === 'item') {
      // W21: pinned occurrences remain visible as workspace marker rows even when their project is popped out.
      if (!inPinnedSection && ctx.isOwnedByForeignProject(row)) {
        continue
      }
      result.push(row)
      continue
    }

    if (row.type === 'imported-worktrees-card' && row.placement === 'repo-group') {
      const hostId = getRepoExecutionHostId(row.repo)
      if (ctx.foreignProjectById.has(projectIdentityOf(hostId, row.repo.id))) {
        continue
      }
    } else if (row.type === 'new-external-worktrees-inbox') {
      const hostId = getRepoExecutionHostId(row.repo)
      if (ctx.foreignProjectById.has(projectIdentityOf(hostId, row.repo.id))) {
        continue
      }
    } else if (row.type === 'pending-creation' && row.repo) {
      const hostId = getRepoExecutionHostId(row.repo)
      if (ctx.foreignProjectById.has(projectIdentityOf(hostId, row.repo.id))) {
        continue
      }
    }

    result.push(row)
  }

  const prunedGroups =
    hasFilters || hidePoppedOut
      ? pruneEmptyProjectGroupHeaders(result, args.collapsedGroups)
      : result
  return hidePoppedOut ? pruneEmptyHostHeaders(prunedGroups) : prunedGroups
}

function applyFlatModeMarkers(
  args: SidebarWindowMarkerArgs,
  lookup: WindowOwnershipLookup,
  ctx: ForeignProjectMarkerContext,
  hasFilters: boolean,
  hidePoppedOut: boolean
): HostSectionRow[] {
  const result: HostSectionRow[] = []
  let pendingLaneHeader: GroupHeaderRow | null = null
  let pendingLaneRows: HostSectionRow[] = []
  let inPinnedSection = false

  const flushLane = (): void => {
    if (!pendingLaneHeader) {
      return
    }
    const header = pendingLaneHeader
    const laneRows = pendingLaneRows
    pendingLaneHeader = null
    pendingLaneRows = []

    if (args.collapsedGroups?.has(header.collapseKey ?? header.key) === true) {
      const nextHeader = filterCollapsedFlatLaneHeader(header, lookup, ctx.foreignProjectWindowKeys)
      if (nextHeader) {
        result.push(nextHeader)
      }
      return
    }

    if (laneRows.length === 0) {
      return
    }
    let workspaceCount = 0
    const nextWorktreeIds: string[] = []
    for (const laneRow of laneRows) {
      if (laneRow.type === 'item') {
        workspaceCount += 1
        nextWorktreeIds.push(laneRow.worktree.id)
      } else if (laneRow.type === 'folder-workspace') {
        workspaceCount += 1
      }
    }
    result.push({
      ...header,
      count: workspaceCount,
      ...(header.worktreeIds ? { worktreeIds: nextWorktreeIds } : {})
    })
    result.push(...laneRows)
  }

  for (const row of args.rows) {
    if (row.type === 'host-header') {
      flushLane()
      inPinnedSection = false
      result.push(row)
      continue
    }
    if (row.type === 'header') {
      flushLane()
      if (row.key === PINNED_GROUP_KEY) {
        inPinnedSection = true
        result.push(row)
      } else {
        inPinnedSection = false
        pendingLaneHeader = row
      }
      continue
    }
    if (row.type === 'item') {
      if (inPinnedSection) {
        result.push(row)
        continue
      }
      if (ctx.isOwnedByForeignProject(row)) {
        continue
      }
    } else if (row.type === 'pending-creation' && row.repo) {
      const hostId = getRepoExecutionHostId(row.repo)
      if (ctx.foreignProjectById.has(projectIdentityOf(hostId, row.repo.id))) {
        continue
      }
    }
    if (pendingLaneHeader) {
      pendingLaneRows.push(row)
    } else {
      result.push(row)
    }
  }
  flushLane()

  if (hidePoppedOut) {
    return pruneEmptyHostHeaders(result)
  }

  const otherWindowMarkers: ProjectWindowMarkerRow[] = []
  for (const entry of ctx.foreignProjectWindows) {
    const refs = ctx.worktreeRefsByProjectWindow.get(entry.windowKey) ?? []
    if (hasFilters && refs.length === 0) {
      continue
    }
    const repo = ctx.resolveRepoForHost(entry.claim.hostId, entry.claim.repoId)
    if (refs.length === 0 && !repo) {
      continue
    }
    otherWindowMarkers.push(ctx.buildProjectMarkerRow(entry, { repo }))
  }

  if (otherWindowMarkers.length > 0) {
    result.push({
      type: 'header',
      key: OTHER_WINDOWS_GROUP_KEY,
      count: otherWindowMarkers.length,
      icon: { kind: 'other-windows' }
    })
    if (!args.collapsedGroups?.has(OTHER_WINDOWS_GROUP_KEY)) {
      result.push(...otherWindowMarkers)
    }
  }

  return result
}
