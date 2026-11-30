import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { HostSectionRow } from './host-section-rows'
import { PINNED_GROUP_KEY } from '../sections/group-keys'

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

// A project group still collapses as one, but only after sectioning: its rows place each copy of
// its header and count toward host badges exactly as when it is expanded (#53131).
function isProjectGroupSectionKey(key: string): boolean {
  return key.startsWith('project-group:')
}

function isDeferredHostSectionKey(key: string): boolean {
  return isHostLaneSectionKey(key) || isProjectGroupSectionKey(key)
}

export function deferHostSectionCollapse(collapsedGroups: Set<string>): Set<string> {
  if (![...collapsedGroups].some(isDeferredHostSectionKey)) {
    return collapsedGroups
  }
  return new Set([...collapsedGroups].filter((key) => !isDeferredHostSectionKey(key)))
}

export function scopeHostSectionCollapse(args: {
  rows: readonly HostSectionRow[]
  collapsedGroups: ReadonlySet<string>
}): HostSectionRow[] {
  let sectionCollapsed = false
  // A collapsed project group hides every row until a header at its own depth or shallower.
  let collapsedGroupDepth: number | null = null
  return args.rows.flatMap((row): HostSectionRow[] => {
    if (row.type === 'host-header') {
      sectionCollapsed = false
      collapsedGroupDepth = null
    }
    if (row.type === 'header') {
      const depth = row.projectGroupDepth ?? 0
      if (collapsedGroupDepth !== null && depth > collapsedGroupDepth) {
        return []
      }
      collapsedGroupDepth = null
      sectionCollapsed = false
      if (isProjectGroupSectionKey(row.key)) {
        collapsedGroupDepth = args.collapsedGroups.has(row.key) ? depth : null
        return [row]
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
