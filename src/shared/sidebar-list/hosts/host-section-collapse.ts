import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { Row } from '../row-types'
import type { HostSectionRow } from './host-section-rows'
import {
  ALL_GROUP_KEY,
  PINNED_GROUP_KEY,
  isProjectGroupHeaderKey,
  isProjectSectionGroupKey
} from '../sections/group-keys'

export function isHostLaneSectionKey(key: string): boolean {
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

/** Host-scoped lane state falls back to the project-view key so switching host filter keeps collapse. */
export function isHostSectionCollapsed(
  collapsedGroups: ReadonlySet<string>,
  key: string,
  hostId: ExecutionHostId
): boolean {
  const collapseKey = getHostSectionCollapseKey(key, hostId)
  return collapsedGroups.has(collapseKey) || (collapseKey !== key && collapsedGroups.has(key))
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
      const scopedCollapseKey = hostId ? getHostSectionCollapseKey(row.key, hostId) : row.key
      // Why: header read/toggle must use whichever key actually hides the lane (scoped or inherited).
      const inheritedUnscoped =
        hostId !== undefined &&
        scopedCollapseKey !== row.key &&
        !args.collapsedGroups.has(scopedCollapseKey) &&
        args.collapsedGroups.has(row.key)
      const collapseKey = inheritedUnscoped ? row.key : scopedCollapseKey
      sectionCollapsed = hostId
        ? isHostSectionCollapsed(args.collapsedGroups, row.key, hostId)
        : args.collapsedGroups.has(collapseKey)
      return [{ ...row, collapseKey }]
    }
    return sectionCollapsed || collapsedGroupDepth !== null ? [] : [row]
  })
}
