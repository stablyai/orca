import {
  ALL_EXECUTION_HOSTS_SCOPE,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type { Row, WorktreeGroupBy } from '../row-types'
import type { HostSectionRow } from './host-section-rows'
import { PINNED_GROUP_KEY, isProjectGroupHeaderKey } from '../sections/group-keys'

/** Lane collapse is per host only where one host owns every lane: Group by Host, or a one-host filter. */
export function usesHostScopedCollapse(view: {
  groupBy: WorktreeGroupBy
  workspaceHostScope: string
  visibleWorkspaceHostIds: readonly string[] | null
}): boolean {
  const visible =
    view.visibleWorkspaceHostIds ??
    (view.workspaceHostScope === ALL_EXECUTION_HOSTS_SCOPE ? null : [view.workspaceHostScope])
  return view.groupBy === 'host' || visible?.length === 1
}

export function isHostLaneSectionKey(key: string): boolean {
  return (
    key === PINNED_GROUP_KEY ||
    key === 'all' ||
    key.startsWith('pr:') ||
    key.startsWith('workspace-status:')
  )
}

export function getHostSectionCollapseKey(key: string, hostId: ExecutionHostId): string {
  return hostId === 'local' || !isHostLaneSectionKey(key) ? key : `${key}:host:${hostId}`
}

/** Host-lane and (if sections may draw) project-group collapse wait so each header copy places. */
export function deferHostSectionCollapse(
  collapsedGroups: Set<string>,
  deferProjectGroups: boolean
): Set<string> {
  const isDeferred = (key: string): boolean =>
    isHostLaneSectionKey(key) || (deferProjectGroups && isProjectGroupHeaderKey(key))
  if (![...collapsedGroups].some(isDeferred)) {
    return collapsedGroups
  }
  return new Set([...collapsedGroups].filter((key) => !isDeferred(key)))
}

/** Group header keys under a collapsed ancestor; planned rows keep the parentage sections drop. */
function getGroupsUnderCollapsedGroup(
  plannedRows: readonly Row[],
  collapsedGroups: ReadonlySet<string>
): ReadonlySet<string> {
  const hidden = new Set<string>()
  if (![...collapsedGroups].some(isProjectGroupHeaderKey)) {
    return hidden
  }
  // Planned rows list a group's header before its child groups', so each parent is seen first.
  const hidesChildrenByGroupId = new Map<string, boolean>()
  for (const row of plannedRows) {
    if (row.type !== 'header' || !row.projectGroup || !('parentGroupId' in row.projectGroup)) {
      continue
    }
    const { id, parentGroupId } = row.projectGroup
    const underCollapsed = !!parentGroupId && hidesChildrenByGroupId.get(parentGroupId) === true
    if (underCollapsed) {
      hidden.add(row.key)
    }
    hidesChildrenByGroupId.set(id, underCollapsed || collapsedGroups.has(row.key))
  }
  return hidden
}

export function scopeHostSectionCollapse(args: {
  rows: readonly HostSectionRow[]
  /** The rows addHostSectionRows sectioned: every project group header the plan listed. */
  plannedRows: readonly Row[]
  collapsedGroups: ReadonlySet<string>
}): HostSectionRow[] {
  const groupsUnderCollapsedGroup = getGroupsUnderCollapsedGroup(
    args.plannedRows,
    args.collapsedGroups
  )
  let sectionCollapsed = false
  // A collapsed project group hides its host section's rows until a header at its depth or above.
  let collapsedGroupDepth: number | null = null
  return args.rows.flatMap((row): HostSectionRow[] => {
    if (row.type === 'host-header') {
      sectionCollapsed = false
      collapsedGroupDepth = null
    }
    if (row.type === 'header') {
      const depth = row.projectGroupDepth ?? 0
      if (isProjectGroupHeaderKey(row.key)) {
        if (groupsUnderCollapsedGroup.has(row.key)) {
          return []
        }
        sectionCollapsed = false
        collapsedGroupDepth = args.collapsedGroups.has(row.key) ? depth : null
        return [row]
      }
      if (collapsedGroupDepth !== null && depth > collapsedGroupDepth) {
        return []
      }
      collapsedGroupDepth = null
      sectionCollapsed = false
      if (!isHostLaneSectionKey(row.key)) {
        return [row]
      }
      const hostId =
        row.hostId ??
        (row.hostWorktreeCounts?.size === 1
          ? row.hostWorktreeCounts.keys().next().value
          : undefined)
      const collapseKey = hostId ? getHostSectionCollapseKey(row.key, hostId) : row.key
      sectionCollapsed = args.collapsedGroups.has(collapseKey)
      return [{ ...row, collapseKey }]
    }
    return sectionCollapsed || collapsedGroupDepth !== null ? [] : [row]
  })
}
