import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type { ProjectGroup } from '../../project/groups/project-group-types'
import type { Row } from '../row-types'
import { getProjectGroupExecutionHostIdForRows } from './host-filtering'
import { getRowHostId, type HostSectionRow } from './host-section-rows'
import {
  ALL_GROUP_KEY,
  PINNED_GROUP_KEY,
  getProjectGroupHeaderKey,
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

/**
 * Keys whose header copies fold per host under host scoping: lanes, and project, repo and
 * project-group headers. The unscoped view draws one copy of each header, so it folds on the
 * bare key; a fold made there and one made under a host filter are separate on purpose.
 */
export function isHostScopedCollapseKey(key: string): boolean {
  return isHostLaneSectionKey(key) || isProjectSectionGroupKey(key)
}

/** A host copy's collapse key; `key` is a bare row or path key, never one already carrying `:host:`. */
export function getHostSectionCollapseKey(key: string, hostId: ExecutionHostId): string {
  return hostId === LOCAL_EXECUTION_HOST_ID || !isHostScopedCollapseKey(key)
    ? key
    : `${key}:host:${hostId}`
}

/** The host a header copy's collapse key names; the inverse of getHostSectionCollapseKey. */
export function getCollapseKeyHostId(rowKey: string, collapseKey: string): ExecutionHostId {
  const prefix = `${rowKey}:host:`
  return collapseKey.startsWith(prefix)
    ? (normalizeExecutionHostId(collapseKey.slice(prefix.length)) ?? LOCAL_EXECUTION_HOST_ID)
    : LOCAL_EXECUTION_HOST_ID
}

/**
 * Host-scoped collapse waits until each header copy is placed and keyed for its host. When every
 * row localizes to one host before planning, that host's project folds apply in the plan, so a
 * folded project's rows are never built.
 */
export function deferHostSectionCollapse(
  collapsedGroups: Set<string>,
  localizedHostId?: ExecutionHostId
): Set<string> {
  const keys = [...collapsedGroups]
  if (!keys.some(isHostScopedCollapseKey)) {
    return collapsedGroups
  }
  const planKeys = new Set(keys.filter((key) => !isHostScopedCollapseKey(key)))
  if (localizedHostId) {
    const suffix = `:host:${localizedHostId}`
    for (const key of keys) {
      if (!isProjectSectionGroupKey(key)) {
        continue
      }
      if (localizedHostId === LOCAL_EXECUTION_HOST_ID) {
        if (!key.includes(':host:')) {
          planKeys.add(key)
        }
      } else if (key.endsWith(suffix)) {
        planKeys.add(key.slice(0, -suffix.length))
      }
    }
  }
  return planKeys
}

/** Whether a group sits under one folded on a host; planned rows keep the parentage sections drop.
 * With no host in context (above host sections), each ancestor is keyed for its own host. */
function createCollapsedAncestorCheck(
  plannedRows: readonly Row[],
  collapsedGroups: ReadonlySet<string>,
  defaultHostId: ExecutionHostId,
  /** In a flat list, the host of each header that is not the list's own. */
  flatHeaderHosts: ReadonlyMap<string, ExecutionHostId>
): (groupId: string, contextHostId: ExecutionHostId | null) => boolean {
  if (![...collapsedGroups].some(isProjectGroupHeaderKey)) {
    return () => false
  }
  const groupsById = new Map<string, ProjectGroup>()
  for (const row of plannedRows) {
    if (row.type === 'header' && row.projectGroup && row.projectGroup.id !== null) {
      groupsById.set(row.projectGroup.id, row.projectGroup)
    }
  }
  // A parent the plan did not list ends the chain.
  const parentOf = (id: string): ProjectGroup | undefined => {
    const parentId = groupsById.get(id)?.parentGroupId
    return parentId ? groupsById.get(parentId) : undefined
  }
  const hiddenByHostAndGroup = new Map<string, boolean>()
  return (groupId, contextHostId) => {
    const memoKey = `${contextHostId ?? ''}\0${groupId}`
    const known = hiddenByHostAndGroup.get(memoKey)
    if (known !== undefined) {
      return known
    }
    let hidden = false
    const seen = new Set([groupId])
    for (
      let parent = parentOf(groupId);
      parent && !seen.has(parent.id);
      parent = parentOf(parent.id)
    ) {
      seen.add(parent.id)
      const parentKey = getProjectGroupHeaderKey(parent.id)
      const hostId =
        flatHeaderHosts.get(parentKey) ??
        contextHostId ??
        getProjectGroupExecutionHostIdForRows(parent, defaultHostId)
      if (collapsedGroups.has(getHostSectionCollapseKey(parentKey, hostId))) {
        hidden = true
        break
      }
    }
    hiddenByHostAndGroup.set(memoKey, hidden)
    return hidden
  }
}

export function scopeHostSectionCollapse(args: {
  rows: readonly HostSectionRow[]
  /** The rows layoutHostSectionRows sectioned: every project group header the plan listed. */
  plannedRows: readonly Row[]
  collapsedGroups: ReadonlySet<string>
  defaultHostId: ExecutionHostId
  /** The one host flat rows belong to when no host headers are drawn. */
  localizedHostId?: ExecutionHostId
}): HostSectionRow[] {
  const isUnderCollapsedGroup = createCollapsedAncestorCheck(
    args.plannedRows,
    args.collapsedGroups,
    args.defaultHostId,
    new Map(
      args.localizedHostId
        ? args.rows.flatMap((row) =>
            row.type === 'header' && row.hostId ? [[row.key, row.hostId] as const] : []
          )
        : []
    )
  )
  let sectionCollapsed = false
  // A collapsed project group hides its host section's rows until a header at its depth or above.
  let collapsedGroupDepth: number | null = null
  let contextHostId: ExecutionHostId | null = args.localizedHostId ?? null
  return args.rows.flatMap((row): HostSectionRow[] => {
    if (row.type === 'host-header') {
      sectionCollapsed = false
      collapsedGroupDepth = null
      contextHostId = row.hostId
    }
    if (row.type === 'header') {
      const depth = row.projectGroupDepth ?? 0
      if (collapsedGroupDepth !== null && depth > collapsedGroupDepth) {
        return []
      }
      collapsedGroupDepth = null
      sectionCollapsed = false
      if (isProjectSectionGroupKey(row.key)) {
        const group = row.repo || row.projectGroup?.id === null ? undefined : row.projectGroup
        if (group && isUnderCollapsedGroup(group.id, contextHostId)) {
          return []
        }
        const hostId =
          row.hostId ??
          contextHostId ??
          getRowHostId(row, args.defaultHostId) ??
          (group ? getProjectGroupExecutionHostIdForRows(group, args.defaultHostId) : null)
        const collapseKey = hostId ? getHostSectionCollapseKey(row.key, hostId) : row.key
        const collapsed = args.collapsedGroups.has(collapseKey)
        if (isProjectGroupHeaderKey(row.key)) {
          collapsedGroupDepth = collapsed ? depth : null
        } else {
          sectionCollapsed = collapsed
        }
        return [collapseKey === row.key ? row : { ...row, collapseKey }]
      }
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
