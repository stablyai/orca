import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type { Worktree } from '../../worktree/types'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import type {
  WorktreeOccurrence,
  WorktreeOccurrencePlan
} from '../lineage/worktree-occurrence-plan'
import type { RenderableFolderWorkspace } from '../folders/folder-workspace-lanes'
import { ALL_GROUP_KEY, PINNED_GROUP_KEY, getWorktreeLineageGroupKey } from '../sections/group-keys'
import { appendWorktreeRows } from '../sections/row-builders'
import type { RepoOfWorktree, Row } from '../row-types'
import { getFolderWorkspaceHostId } from './folder-workspace-host-id'
import { countWorkspaceRows } from './host-section-workspace-count'
import type { HostSectionOption, HostSectionRow } from './host-section-rows'

/** The flat plan's sections that Group by Host lists, pins first. */
const HOST_SECTION_KEYS = [PINNED_GROUP_KEY, ALL_GROUP_KEY] as const

export type OccurrenceHosts = {
  folderPairByIdentity: ReadonlyMap<string, RenderableFolderWorkspace>
  /** The host whose section shows the occurrence: a nested workspace stays with its lineage root. */
  hostOf: (occurrence: WorktreeOccurrence<Worktree>) => ExecutionHostId
  isFolder: (occurrence: WorktreeOccurrence<Worktree>) => boolean
}

export function createOccurrenceHosts(
  repoOf: RepoOfWorktree,
  folderPairByIdentity: ReadonlyMap<string, RenderableFolderWorkspace>,
  defaultHostId: ExecutionHostId
): OccurrenceHosts {
  const folderOf = (worktree: Worktree) =>
    folderPairByIdentity.size > 0
      ? folderPairByIdentity.get(getWorktreeHostIdentity(worktree))
      : undefined
  const ownHostOf = (worktree: Worktree): ExecutionHostId => {
    const folder = folderOf(worktree)
    return folder
      ? getFolderWorkspaceHostId(folder.folderWorkspace, folder.projectGroup, defaultHostId)
      : getWorktreeExecutionHostId(worktree, repoOf(worktree), defaultHostId)
  }
  // Each occurrence's lineage-root host, filled once per path so deep trees stay linear.
  const rootHostByOccurrence = new Map<WorktreeOccurrence<Worktree>, ExecutionHostId>()
  const rootHostOf = (occurrence: WorktreeOccurrence<Worktree>): ExecutionHostId => {
    const path: WorktreeOccurrence<Worktree>[] = []
    let current = occurrence
    while (current.parent && !rootHostByOccurrence.has(current)) {
      path.push(current)
      current = current.parent
    }
    const hostId = rootHostByOccurrence.get(current) ?? ownHostOf(current.row)
    path.push(current)
    for (const visited of path) {
      rootHostByOccurrence.set(visited, hostId)
    }
    return hostId
  }
  return {
    folderPairByIdentity,
    hostOf: (occurrence) =>
      occurrence.depth === 0 || folderOf(occurrence.row)
        ? ownHostOf(occurrence.row)
        : rootHostOf(occurrence),
    isFolder: (occurrence) => folderOf(occurrence.row) !== undefined
  }
}

/** Group by Host's rows, leaving out those of collapsed hosts so they are never built. */
export function appendHostSectionWorktreeRows(
  result: Row[],
  repoOf: RepoOfWorktree,
  plan: WorktreeOccurrencePlan<Worktree>,
  collapsedGroups: Set<string>,
  options: {
    hosts: OccurrenceHosts
    hostContextLabelByWorktreeIdentity?: ReadonlyMap<string, string>
  }
): void {
  const { hosts } = options
  const includeOccurrence = (occurrence: WorktreeOccurrence<Worktree>) =>
    !collapsedGroups.has(`host:${hosts.hostOf(occurrence)}`)
  for (const sectionKey of HOST_SECTION_KEYS) {
    appendWorktreeRows(result, repoOf, plan, {
      collapsedGroups,
      groupDepth: 0,
      sectionKey,
      hostContextLabelByWorktreeIdentity: options.hostContextLabelByWorktreeIdentity,
      folderPairByIdentity: hosts.folderPairByIdentity,
      includeOccurrence
    })
  }
}

/** Each host's workspace count: the rows its section shows when open, each workspace once. */
export function countHostSectionWorkspaces(
  plan: WorktreeOccurrencePlan<Worktree>,
  collapsedGroups: ReadonlySet<string>,
  hosts: OccurrenceHosts
): Map<ExecutionHostId, number> {
  const counts = new Map<ExecutionHostId, number>()
  const countedIds = new Map<ExecutionHostId, Set<string>>()
  for (const sectionKey of HOST_SECTION_KEYS) {
    const occurrences = plan.bySection.get(sectionKey)
    if (!occurrences) {
      continue
    }
    // Lineage disclosure inline: a collapsed parent hides the deeper occurrences that follow it.
    let hiddenBelowDepth = Number.POSITIVE_INFINITY
    for (const occurrence of occurrences) {
      if (occurrence.depth > hiddenBelowDepth) {
        continue
      }
      hiddenBelowDepth =
        occurrence.childCount > 0 && collapsedGroups.has(getWorktreeLineageGroupKey(occurrence.row))
          ? occurrence.depth
          : Number.POSITIVE_INFINITY
      const hostId = hosts.hostOf(occurrence)
      if (!hosts.isFolder(occurrence)) {
        let ids = countedIds.get(hostId)
        if (!ids) {
          ids = new Set()
          countedIds.set(hostId, ids)
        }
        if (ids.has(occurrence.row.id)) {
          continue
        }
        ids.add(occurrence.row.id)
      }
      counts.set(hostId, (counts.get(hostId) ?? 0) + 1)
    }
  }
  return counts
}

/** Group by Host's rows and counts over one plan. */
export function planHostSections(
  plan: WorktreeOccurrencePlan<Worktree>,
  repoOf: RepoOfWorktree,
  folderPairByIdentity: ReadonlyMap<string, RenderableFolderWorkspace>,
  defaultHostId: ExecutionHostId
) {
  const hosts = createOccurrenceHosts(repoOf, folderPairByIdentity, defaultHostId)
  return {
    appendRows: (
      result: Row[],
      collapsedGroups: Set<string>,
      hostContextLabelByWorktreeIdentity?: ReadonlyMap<string, string>
    ) =>
      appendHostSectionWorktreeRows(result, repoOf, plan, collapsedGroups, {
        hosts,
        hostContextLabelByWorktreeIdentity
      }),
    countWorkspaces: (collapsedGroups: ReadonlySet<string>) =>
      countHostSectionWorkspaces(plan, collapsedGroups, hosts)
  }
}

/** Seam helper for Group by Host while the Hosts filter still draws implicit host sections in host-section-rows.ts. */
export function buildGroupByHostSectionRows(
  args: {
    rows: readonly Row[]
    hostOptions: readonly HostSectionOption[]
    defaultHostId: ExecutionHostId
    localHostLabel: string
    collapsedHostKeys?: ReadonlySet<string>
    forceCollapseHosts?: boolean
    hostWorkspaceCounts?: ReadonlyMap<ExecutionHostId, number>
  },
  getRowHostId: (row: Row, defaultHostId: ExecutionHostId) => ExecutionHostId | null,
  getFallbackHost: (hostId: ExecutionHostId, localHostLabel: string) => HostSectionOption
): HostSectionRow[] {
  const hostOptionsById = new Map(args.hostOptions.map((host) => [host.id, host]))
  const rowsByHostId = new Map<ExecutionHostId, Row[]>()
  const globalRows: Row[] = []
  let lineageRootHostId: ExecutionHostId | null = null
  for (const row of args.rows) {
    if (row.type === 'header') {
      continue
    }
    const ownHostId = getRowHostId(row, args.defaultHostId)
    if (row.type === 'item' && row.depth === 0) {
      lineageRootHostId = ownHostId
    } else if (row.type !== 'item') {
      lineageRootHostId = null
    }
    const rowHostId =
      row.type === 'item' && row.depth > 0 && lineageRootHostId ? lineageRootHostId : ownHostId
    if (!rowHostId) {
      globalRows.push(row)
      continue
    }
    const hostRows = rowsByHostId.get(rowHostId) ?? []
    hostRows.push(row)
    rowsByHostId.set(rowHostId, hostRows)
  }
  const counts = args.hostWorkspaceCounts
  const hasSection = (hostId: ExecutionHostId) =>
    rowsByHostId.has(hostId) || (counts?.get(hostId) ?? 0) > 0
  const hostOrder: ExecutionHostId[] = []
  for (const host of args.hostOptions) {
    if (hasSection(host.id)) {
      hostOrder.push(host.id)
    }
  }
  for (const hostId of new Set([...rowsByHostId.keys(), ...(counts?.keys() ?? [])])) {
    if (!hostOptionsById.has(hostId) && hasSection(hostId)) {
      hostOrder.push(hostId)
    }
  }
  const result: HostSectionRow[] = [...globalRows]
  for (const hostId of hostOrder) {
    const hostRows = rowsByHostId.get(hostId) ?? []
    const host = hostOptionsById.get(hostId) ?? getFallbackHost(hostId, args.localHostLabel)
    const collapsed =
      args.forceCollapseHosts || (args.collapsedHostKeys?.has(`host:${host.id}`) ?? false)
    result.push({
      type: 'host-header',
      key: `host:${host.id}`,
      hostId: host.id,
      kind: host.kind,
      label: host.label,
      isDefaultLocalLabel: host.isDefaultLocalLabel,
      detail: host.detail,
      health: host.health,
      ...(host.compatibility ? { compatibility: host.compatibility } : {}),
      ...(host.blockedReason ? { blockedReason: host.blockedReason } : {}),
      ...(host.vmState ? { vmState: host.vmState } : {}),
      connectionStatus: host.connectionStatus,
      collapsed,
      count: counts?.get(hostId) ?? countWorkspaceRows(hostRows)
    })
    if (!collapsed) {
      result.push(
        ...hostRows.map((row): Row =>
          'hostContextLabel' in row &&
          row.hostContextLabel &&
          getRowHostId(row, args.defaultHostId) === hostId
            ? { ...row, hostContextLabel: undefined }
            : row
        )
      )
    }
  }
  return result
}
