import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { Row } from '../row-types'
import type { HostSectionRow } from './host-section-rows'
import { PINNED_GROUP_KEY, getProjectGroupHeaderKey } from '../sections/group-keys'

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

function isProjectGroupSectionKey(key: string): boolean {
  return key.startsWith('project-group:')
}

/** With several host sections, a project group still collapses as one but only after sectioning:
 * its rows place each copy of its header and count toward host badges as when expanded (#53131).
 * `deferProjectGroups`: mayDrawHostSections for the view, so one-host views collapse at plan time. */
export function deferHostSectionCollapse(
  collapsedGroups: Set<string>,
  deferProjectGroups: boolean
): Set<string> {
  const isDeferred = (key: string): boolean =>
    isHostLaneSectionKey(key) || (deferProjectGroups && isProjectGroupSectionKey(key))
  if (![...collapsedGroups].some(isDeferred)) {
    return collapsedGroups
  }
  return new Set([...collapsedGroups].filter((key) => !isDeferred(key)))
}

/** Project group ids with a collapsed ancestor group, by real parentage over the planned rows:
 * a group with no rows sits outside host sections, and a collapsed host section drops its parent's
 * header, so the sectioned rows cannot tell. A parent the plan did not list ends the chain. */
function getGroupsUnderCollapsedGroup(
  plannedRows: readonly Row[],
  collapsedGroups: ReadonlySet<string>
): ReadonlySet<string> {
  const hidden = new Set<string>()
  if (![...collapsedGroups].some(isProjectGroupSectionKey)) {
    return hidden
  }
  // Planned rows list a group's header before its child groups', so each parent is seen first.
  const hidesChildrenByGroupId = new Map<string, boolean>()
  for (const row of plannedRows) {
    if (
      row.type !== 'header' ||
      row.repo ||
      !row.projectGroup ||
      !('parentGroupId' in row.projectGroup)
    ) {
      continue
    }
    const { id, parentGroupId } = row.projectGroup
    const underCollapsed = !!parentGroupId && hidesChildrenByGroupId.get(parentGroupId) === true
    if (underCollapsed) {
      hidden.add(id)
    }
    hidesChildrenByGroupId.set(
      id,
      underCollapsed || collapsedGroups.has(getProjectGroupHeaderKey(id))
    )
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
  // Inside a host section, a collapsed project group hides every row until a header at its own
  // depth or shallower; the path drawn before each run of rows keeps that nesting exact.
  let collapsedGroupDepth: number | null = null
  return args.rows.flatMap((row): HostSectionRow[] => {
    if (row.type === 'host-header') {
      sectionCollapsed = false
      collapsedGroupDepth = null
    }
    if (row.type === 'header') {
      const depth = row.projectGroupDepth ?? 0
      if (isProjectGroupSectionKey(row.key)) {
        if (
          row.projectGroup?.id &&
          !row.repo &&
          groupsUnderCollapsedGroup.has(row.projectGroup.id)
        ) {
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
