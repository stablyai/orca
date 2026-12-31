import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { Row } from '../row-types'
import { getRowHostId, type HostSectionRow } from './host-section-rows'
import {
  ALL_GROUP_KEY,
  PINNED_GROUP_KEY,
  isProjectGroupHeaderKey,
  isProjectSectionGroupKey
} from '../sections/group-keys'

function isHostLaneSectionKey(key: string): boolean {
  return (
    key === PINNED_GROUP_KEY ||
    key === ALL_GROUP_KEY ||
    key.startsWith('pr:') ||
    key.startsWith('workspace-status:')
  )
}

// Group by replaces lane and project headers. Pinned sections are shared by every mode.
export function isGroupByCollapseKey(key: string): boolean {
  return (
    isProjectSectionGroupKey(key) ||
    (key !== PINNED_GROUP_KEY && isHostLaneSectionKey(key)) ||
    key.startsWith(`${ALL_GROUP_KEY}:host:`)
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

export function hasHostScopedGroups(rows: readonly HostSectionRow[]): boolean {
  return rows.some(
    (row) => row.type === 'host-header' || (row.type === 'header' && row.collapseKey !== undefined)
  )
}

/** A flat list draws no host headers: a header over nested rows from other hosts has its top rows' host. */
function getTopRowsHostId(
  rows: readonly HostSectionRow[],
  headerIndex: number,
  defaultHostId: ExecutionHostId
): ExecutionHostId | undefined {
  let hostId: ExecutionHostId | undefined
  for (let i = headerIndex + 1; i < rows.length; i += 1) {
    const row = rows[i]
    if (row.type === 'header' || row.type === 'host-header') {
      break
    }
    if ((row.type !== 'item' && row.type !== 'folder-workspace') || row.depth > 0) {
      continue
    }
    const rowHostId = getRowHostId(row, defaultHostId) ?? undefined
    if (hostId && rowHostId !== hostId) {
      return undefined
    }
    hostId = rowHostId
  }
  return hostId
}

export function scopeHostSectionCollapse(args: {
  rows: readonly HostSectionRow[]
  /** The rows addHostSectionRows sectioned: every project group header the plan listed. */
  plannedRows: readonly Row[]
  collapsedGroups: ReadonlySet<string>
  defaultHostId: ExecutionHostId
  scopeLaneKeys: boolean
}): HostSectionRow[] {
  const groupsUnderCollapsedGroup = getGroupsUnderCollapsedGroup(
    args.plannedRows,
    args.collapsedGroups
  )
  let sectionCollapsed = false
  // A collapsed project group hides its host section's rows until a header at its depth or above.
  let collapsedGroupDepth: number | null = null
  return args.rows.flatMap((row, index): HostSectionRow[] => {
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
      if (!args.scopeLaneKeys) {
        sectionCollapsed = args.collapsedGroups.has(row.key)
        return [row]
      }
      const hostId =
        row.hostId ??
        (row.hostWorktreeCounts?.size === 1
          ? row.hostWorktreeCounts.keys().next().value
          : getTopRowsHostId(args.rows, index, args.defaultHostId))
      const collapseKey = hostId ? getHostSectionCollapseKey(row.key, hostId) : row.key
      sectionCollapsed = args.collapsedGroups.has(collapseKey)
      return [{ ...row, collapseKey }]
    }
    if (row.type === 'imported-worktrees-card' && row.placement === 'all-projects') {
      return [row]
    }
    return sectionCollapsed || collapsedGroupDepth !== null ? [] : [row]
  })
}
