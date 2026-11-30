import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { Row } from '../row-types'
import type { HostSectionRow } from './host-section-rows'
import { mayDrawHostSections, type HostSectionScope } from './host-section-visibility'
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

// With several host sections, a project group still collapses as one but only after sectioning:
// its rows place each copy of its header and count toward host badges as when expanded (#53131).
function isProjectGroupSectionKey(key: string): boolean {
  return key.startsWith('project-group:')
}

export function deferHostSectionCollapse(
  collapsedGroups: Set<string>,
  scope: HostSectionScope
): Set<string> {
  const deferProjectGroups = mayDrawHostSections(scope)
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
  const parentIdByGroupId = new Map<string, string | null>()
  for (const row of plannedRows) {
    if (
      row.type === 'header' &&
      !row.repo &&
      row.projectGroup &&
      'parentGroupId' in row.projectGroup
    ) {
      parentIdByGroupId.set(row.projectGroup.id, row.projectGroup.parentGroupId)
    }
  }
  // Each group's answer is kept, so every chain is walked once.
  const underCollapsedByGroupId = new Map<string, boolean>()
  for (const groupId of parentIdByGroupId.keys()) {
    const chain: string[] = []
    const seen = new Set<string>()
    let groupInChain = groupId
    let underCollapsed = false
    for (;;) {
      const known = underCollapsedByGroupId.get(groupInChain)
      if (known !== undefined) {
        underCollapsed = known
        break
      }
      chain.push(groupInChain)
      seen.add(groupInChain)
      const parentId = parentIdByGroupId.get(groupInChain)
      if (!parentId || seen.has(parentId) || !parentIdByGroupId.has(parentId)) {
        break
      }
      if (collapsedGroups.has(getProjectGroupHeaderKey(parentId))) {
        underCollapsed = true
        break
      }
      groupInChain = parentId
    }
    for (const id of chain) {
      underCollapsedByGroupId.set(id, underCollapsed)
      if (underCollapsed) {
        hidden.add(id)
      }
    }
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
