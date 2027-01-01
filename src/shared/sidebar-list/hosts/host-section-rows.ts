import {
  ALL_EXECUTION_HOSTS_SCOPE,
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostIdOrDefault,
  getWorktreeExecutionHostId,
  type ExecutionHostId,
  type ExecutionHostKind,
  type ExecutionHostScope
} from '../../execution-host/execution-host'
import type {
  ExecutionHostHealth,
  ExecutionHostVmState
} from '../../execution-host/execution-host-health'
import type { RuntimeCompatVerdict } from '../../remote-runtime/protocol/protocol-compat'
import type { RuntimeHostBlockedReason } from '../../remote-runtime/host-status/runtime-host-status'
import type { SshConnectionStatus } from '../../remote-runtime/ssh/ssh-types'
import type { Repo } from '../../repository/repo-types'
import type { Row } from '../row-types'
import { getFolderWorkspaceHostId } from './folder-workspace-host-id'
import {
  createEmittedPathTracker,
  createPendingPathCache,
  getProjectGroupHeaderDepth
} from './host-section-header-path'
import { getProjectGroupExecutionHostIdForRows, getVisibleSidebarHostIds } from './host-filtering'
import { summarizeHostRows } from './host-section-workspace-count'
import { localizeProjectHeader, localizeRowsToHost } from './project-header-localization'
import type { SidebarOccurrencePlan } from './sidebar-row-host'

export type HostSectionOption = {
  id: ExecutionHostId
  kind: ExecutionHostKind
  label: string
  isDefaultLocalLabel?: boolean
  detail: string
  health: ExecutionHostHealth
  // Keep skew direction to deep-link the appropriate client/server update guidance.
  compatibility?: RuntimeCompatVerdict
  // Why: a revoked pairing needs "Re-pair", not the update guidance a version block gets.
  blockedReason?: RuntimeHostBlockedReason
  // A VM-backed host's lifecycle explains suspended/waking/resume-failed without a transport fault.
  vmState?: ExecutionHostVmState
  connectionStatus?: SshConnectionStatus
}

export type HostHeaderRow = Omit<HostSectionOption, 'id'> & {
  type: 'host-header'
  key: string
  hostId: ExecutionHostId
  collapsed: boolean
  collapsedHeaderKeys?: readonly string[]
  count: number
}

export type HostSectionRow = Row | HostHeaderRow

export function getRowHostId(row: Row, defaultHostId: ExecutionHostId): ExecutionHostId | null {
  switch (row.type) {
    case 'item':
      return getWorktreeExecutionHostId(row.worktree, row.repo, defaultHostId)
    case 'imported-worktrees-card':
      return row.placement === 'all-projects'
        ? row.hostId
        : getRepoExecutionHostIdOrDefault(row.repo, defaultHostId)
    case 'pending-creation':
    case 'new-external-worktrees-inbox':
      return getRepoExecutionHostIdOrDefault(row.repo, defaultHostId)
    case 'folder-workspace':
      return getFolderWorkspaceHostId(row.folderWorkspace, row.projectGroup, defaultHostId)
    case 'project-window-marker':
      return row.hostId
    case 'header':
      return row.repo ? getRepoExecutionHostIdOrDefault(row.repo, defaultHostId) : null
  }
}

export function getFallbackHost(
  hostId: ExecutionHostId,
  localHostLabel: string
): HostSectionOption {
  const isLocal = hostId === LOCAL_EXECUTION_HOST_ID
  return {
    id: hostId,
    kind: isLocal ? 'local' : hostId.startsWith('ssh:') ? 'ssh' : 'runtime',
    label: isLocal ? localHostLabel : hostId,
    isDefaultLocalLabel: isLocal,
    detail: isLocal ? 'This computer' : 'Host',
    health: isLocal ? 'local' : 'available'
  }
}

type HostSectionArgs = {
  rows: readonly Row[]
  hostOptions: readonly HostSectionOption[]
  workspaceHostOrder?: readonly ExecutionHostId[]
  workspaceHostScope: ExecutionHostScope
  visibleWorkspaceHostIds?: readonly ExecutionHostId[] | null
  defaultHostId: ExecutionHostId
  /** The listed host's own name for itself; a phone reader must not derive it from its own platform. */
  localHostLabel: string
  // Reuse persisted host:<hostId> collapsed-group keys across restarts.
  collapsedHostKeys?: ReadonlySet<string>
  forceCollapseHosts?: boolean
  // Projects remain primary in the default view; explicit host filters retain operational host headers.
  preferProjectGrouping?: boolean
  /** Places a project group with no rows of its own in its projects' host sections. */
  getProjectGroupHostIds?: (groupId: string) => readonly ExecutionHostId[]
  hostIdOf: SidebarOccurrencePlan['hostIdOf']
  /** The checkout whose icon a project header shared by every host draws. */
  getProjectIconRepo?: (sectionKey: string) => Repo | undefined
}

type HeaderRow = Extract<Row, { type: 'header' }>

type HostDistribution = {
  /** Each host's rows with the headers above them, in list order. */
  rowsByHostId: ReadonlyMap<ExecutionHostId, readonly Row[]>
  /** Hosts with rows beyond empty group headers; only these decide whether host sections show. */
  contentHostIds: ReadonlySet<ExecutionHostId>
  /** Rows that belong to no host. */
  globalRows: readonly Row[]
  /** Ancestor copies drawn only to place an empty group; a copy above real rows stays primary. */
  placementOnlyRows: ReadonlySet<Row>
}

/** Sorts the list's rows by host and repeats the headers above them for each host. */
function distributeRowsToHosts(
  args: HostSectionArgs,
  visibleHostIds: readonly ExecutionHostId[] | null
): HostDistribution {
  const rowsByHostId = new Map<ExecutionHostId, Row[]>()
  const contentHostIds = new Set<ExecutionHostId>()
  const globalRows: Row[] = []
  // The headers above the next host-owned row: one lane header, or a project group's path.
  let pendingRows: HeaderRow[] = []
  const usedPendingRows = new Set<Row>()
  const emittedPaths = createEmittedPathTracker()
  const placementOnlyRows = new Set<Row>()
  const getPendingPath = createPendingPathCache()
  const hostRowsOf = (hostId: ExecutionHostId): Row[] => {
    const rows = rowsByHostId.get(hostId) ?? []
    rowsByHostId.set(hostId, rows)
    return rows
  }

  /** Each project group without rows still shows on its own or its projects' hosts. */
  const drawEmptyGroups = (unused: readonly HeaderRow[]): void => {
    // Why: every group's path here is a prefix of one pending path, so each host draws only
    // the path to its deepest group; per-group draws were quadratic in nesting depth.
    const pathLengthByHostId = new Map<ExecutionHostId, number>()
    let pathLength = 0
    for (const row of unused) {
      if (!row.projectGroup || row.projectGroup.id === null) {
        globalRows.push(row)
        continue
      }
      // A group with no rows of its own goes to its projects' selected hosts, else to its own host;
      // whether it shows at all stays with the host filter (filterProjectGroupsForVisibleHosts).
      const projectHostIds = row.count ? [] : args.getProjectGroupHostIds?.(row.projectGroup.id)
      const selected = projectHostIds?.filter((id) => visibleHostIds?.includes(id) !== false)
      const hostIds = selected?.length
        ? selected
        : [getProjectGroupExecutionHostIdForRows(row.projectGroup, args.defaultHostId)]
      // `unused` keeps pendingRows' order, so each search resumes after the previous group.
      pathLength = pendingRows.indexOf(row, pathLength) + 1
      hostIds.forEach((hostId) => pathLengthByHostId.set(hostId, pathLength))
      // Ancestors drawn above it stay unused, so each still gets a copy on its own hosts.
      usedPendingRows.add(row)
    }
    for (const [hostId, length] of pathLengthByHostId) {
      // A group's pending path holds only group headers, so each host keeps every row of it.
      emittedPaths
        .appendPrefix(hostRowsOf(hostId), hostId, getPendingPath(pendingRows, hostId), length)
        .forEach((drawn) => placementOnlyRows.add(drawn))
    }
  }

  /** A lane header without rows of its own, e.g. a collapsed one, shows on every host it counts. */
  const drawCountedHeaders = (unused: readonly HeaderRow[]): void => {
    for (const row of unused) {
      for (const [hostId, count] of row.hostWorktreeCounts ?? []) {
        if (count <= 0) {
          continue
        }
        contentHostIds.add(hostId)
        const worktreeIds = row.hostWorktreeIds?.get(hostId) ?? row.worktreeIds
        hostRowsOf(hostId).push({ ...row, count, hostId, worktreeIds })
      }
    }
  }

  // Runs before pendingRows drops `rows`, so pendingRows still holds their enclosing path.
  const flushUnusedPendingRows = (rows: readonly HeaderRow[]): void => {
    const unused = rows.filter((row) => !usedPendingRows.has(row))
    if (unused.some((row) => row.hostWorktreeCounts)) {
      drawCountedHeaders(unused)
    } else {
      drawEmptyGroups(unused)
    }
  }

  const pushHostRow = (row: Row, rowHostId: ExecutionHostId): void => {
    const hostRows = hostRowsOf(rowHostId)
    const pendingPath = getPendingPath(pendingRows, rowHostId)
    const above = emittedPaths.append(hostRows, rowHostId, pendingPath.rows, pendingPath.keys)
    if (placementOnlyRows.size > 0) {
      above.forEach((copy) => placementOnlyRows.delete(copy))
    }
    if (pendingPath.rows.length > 0) {
      pendingRows.forEach((pendingRow) => usedPendingRows.add(pendingRow))
    }
    hostRows.push(row)
    contentHostIds.add(rowHostId)
  }

  // Pending headers that do not enclose a header at `depth` end before it.
  const retainPendingAncestors = (depth: number): void => {
    const kept =
      depth > 0
        ? pendingRows.filter((pending) => (getProjectGroupHeaderDepth(pending) ?? depth) < depth)
        : []
    flushUnusedPendingRows(pendingRows.filter((pending) => !kept.includes(pending)))
    pendingRows = kept
  }

  // A nested child stays in its lineage root's section, even when it runs on another machine.
  let lineageRootHostId: ExecutionHostId | null = null
  for (const row of args.rows) {
    if (row.type === 'header' && row.repo) {
      retainPendingAncestors(row.projectGroupDepth ?? 0)
    }
    if (row.type === 'header' && row.hostRepos) {
      // A project on several hosts heads each host's own rows, including when collapsed.
      for (const hostId of row.hostRepos.keys()) {
        pushHostRow(localizeProjectHeader(row, hostId), hostId)
      }
      continue
    }
    const ownHostId = getRowHostId(row, args.defaultHostId)
    if ((row.type === 'item' || row.type === 'folder-workspace') && row.depth === 0) {
      lineageRootHostId = ownHostId
    }
    const rowHostId =
      row.type === 'item' && row.depth > 0 && lineageRootHostId ? lineageRootHostId : ownHostId
    if (rowHostId) {
      pushHostRow(row, rowHostId)
      continue
    }
    // Buffer grouping headers for each host run so host headers enclose existing grouping.
    if (row.type === 'header') {
      // A nested group keeps its ancestors pending, so each host section gets the whole path.
      retainPendingAncestors(getProjectGroupHeaderDepth(row) ?? 0)
      pendingRows = [...pendingRows, row]
    } else {
      globalRows.push(row)
    }
  }

  flushUnusedPendingRows(pendingRows)
  return { rowsByHostId, contentHostIds, globalRows, placementOnlyRows }
}

function hostHeaderRow(
  args: HostSectionArgs,
  host: HostSectionOption,
  collapsed: boolean,
  hostRows: readonly Row[]
): HostHeaderRow {
  return {
    type: 'host-header',
    key: `host:${host.id}`,
    hostId: host.id,
    kind: host.kind,
    label: host.label,
    isDefaultLocalLabel: host.isDefaultLocalLabel,
    detail: host.detail,
    health: host.health,
    compatibility: host.compatibility,
    ...(host.blockedReason ? { blockedReason: host.blockedReason } : {}),
    ...(host.vmState ? { vmState: host.vmState } : {}),
    connectionStatus: host.connectionStatus,
    collapsed,
    ...summarizeHostRows(hostRows, collapsed && !args.forceCollapseHosts, host.id, args.hostIdOf)
  }
}

/** Draws a header under a host: the first copy above real rows is primary, later ones repeat it. */
function createSectionHeaderLocalizer({ rowsByHostId, placementOnlyRows }: HostDistribution) {
  const drawnKeys = new Set<string>()
  // Why: the primary copy keeps the drag handle and section boundary, so it goes above real rows.
  const contentKeys = new Set<string>()
  if (placementOnlyRows.size > 0) {
    for (const rows of rowsByHostId.values()) {
      for (const row of rows) {
        if (row.type === 'header' && !placementOnlyRows.has(row)) {
          contentKeys.add(row.key)
        }
      }
    }
  }
  return (row: HeaderRow, hostId: ExecutionHostId): HeaderRow => {
    const repeated =
      drawnKeys.has(row.key) || (placementOnlyRows.has(row) && contentKeys.has(row.key))
    if (repeated) {
      return { ...row, hostId: row.hostId ?? hostId, repeated: true }
    }
    drawnKeys.add(row.key)
    return row.hostId ? row : { ...row, hostId }
  }
}

export function addHostSectionRows(args: HostSectionArgs): HostSectionRow[] {
  const visibleHostIds = getVisibleSidebarHostIds(
    args.visibleWorkspaceHostIds,
    args.workspaceHostScope
  )
  if (
    args.preferProjectGrouping &&
    args.workspaceHostScope === ALL_EXECUTION_HOSTS_SCOPE &&
    !args.visibleWorkspaceHostIds
  ) {
    return args.rows.map((row) => {
      if (row.type !== 'header' || !row.repo) {
        return row
      }
      const iconRepo = args.getProjectIconRepo?.(row.key)
      return iconRepo && iconRepo !== row.repo ? { ...row, iconRepo } : row
    })
  }
  if (visibleHostIds && visibleHostIds.length <= 1) {
    return localizeRowsToHost(args.rows, visibleHostIds[0])
  }
  if (args.hostOptions.length <= 1) {
    return localizeRowsToHost(args.rows, args.hostOptions[0]?.id)
  }

  const distribution = distributeRowsToHosts(args, visibleHostIds)
  const { rowsByHostId, contentHostIds } = distribution

  // Show host headers only for mixed hosts; registered empty hosts remain in the scope picker.
  if (contentHostIds.size <= 1) {
    return localizeRowsToHost(args.rows, contentHostIds.values().next().value)
  }

  const hostOptionsById = new Map(args.hostOptions.map((host) => [host.id, host]))
  const hostOrder = new Set([
    ...(args.workspaceHostOrder ?? []),
    ...hostOptionsById.keys(),
    ...rowsByHostId.keys()
  ])
  const localizeSectionHeader = createSectionHeaderLocalizer(distribution)
  const result: HostSectionRow[] = [...distribution.globalRows]
  for (const hostId of hostOrder) {
    const hostRows = rowsByHostId.get(hostId)
    if (!hostRows || hostRows.length === 0) {
      continue
    }
    const host = hostOptionsById.get(hostId) ?? getFallbackHost(hostId, args.localHostLabel)
    const collapsed =
      args.forceCollapseHosts || (args.collapsedHostKeys?.has(`host:${host.id}`) ?? false)
    result.push(hostHeaderRow(args, host, collapsed, hostRows))
    if (collapsed) {
      continue
    }
    for (const row of hostRows) {
      if (row.type === 'header') {
        // A header names its section's host, so repeated copies stay distinct and act on that host.
        result.push(localizeSectionHeader(row, hostId))
      } else if (
        // The enclosing host header already names the owner, unless a nested child runs elsewhere.
        'hostContextLabel' in row &&
        row.hostContextLabel &&
        getRowHostId(row, args.defaultHostId) === hostId
      ) {
        result.push({ ...row, hostContextLabel: undefined })
      } else {
        result.push(row)
      }
    }
  }

  return result
}
