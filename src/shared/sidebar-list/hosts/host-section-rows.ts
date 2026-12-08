import {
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
import type { Row } from '../row-types'
import { getFolderWorkspaceHostId } from './folder-workspace-host-id'
import { getVisibleSidebarHostIds } from './host-filtering'
import { countWorkspaceRows } from './host-section-workspace-count'
import { createHostSectionResolver } from '../host-section-aliases'
import {
  localizeProjectHeaderToShownHosts,
  localizeRowsToHost
} from './project-header-localization'

export type HostHeaderRow = {
  type: 'host-header'
  key: string
  hostId: ExecutionHostId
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
  collapsed: boolean
  count: number
}

export type HostSectionRow = Row | HostHeaderRow

export type HostSectionOption = {
  id: ExecutionHostId
  kind: ExecutionHostKind
  label: string
  isDefaultLocalLabel?: boolean
  detail: string
  health: ExecutionHostHealth
  compatibility?: RuntimeCompatVerdict
  blockedReason?: RuntimeHostBlockedReason
  vmState?: ExecutionHostVmState
  connectionStatus?: SshConnectionStatus
  /** Shares the section of the host it merged into (see host-section-aliases). */
  mergedIntoHostId?: ExecutionHostId
}

function getRowHostId(row: Row, defaultHostId: ExecutionHostId): ExecutionHostId | null {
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
    case 'header':
      return row.repo ? getRepoExecutionHostIdOrDefault(row.repo, defaultHostId) : null
  }
}

function getFallbackHost(hostId: ExecutionHostId, localHostLabel: string): HostSectionOption {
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

function sumCountsBySection(
  counts: ReadonlyMap<ExecutionHostId, number> | undefined,
  resolveHost: (hostId: ExecutionHostId) => ExecutionHostId
): ReadonlyMap<ExecutionHostId, number> | undefined {
  if (!counts) {
    return counts
  }
  const summed = new Map<ExecutionHostId, number>()
  for (const [hostId, count] of counts) {
    const shown = resolveHost(hostId)
    summed.set(shown, (summed.get(shown) ?? 0) + count)
  }
  return summed
}

export function addHostSectionRows(args: {
  rows: readonly Row[]
  hostOptions: readonly HostSectionOption[]
  workspaceHostScope: ExecutionHostScope
  visibleWorkspaceHostIds?: readonly ExecutionHostId[] | null
  defaultHostId: ExecutionHostId
  /** The listed host's own name for itself; a phone reader must not derive it from its own platform. */
  localHostLabel: string
  // Reuse persisted host:<hostId> collapsed-group keys across restarts.
  collapsedHostKeys?: ReadonlySet<string>
  forceCollapseHosts?: boolean
  /** Group by Host: rows planned flat; the Hosts filter alone never draws host sections. */
  groupByHost: boolean
  /** Each host's workspace count from the plan, which builds no rows for a collapsed host. */
  hostWorkspaceCounts?: ReadonlyMap<ExecutionHostId, number>
}): HostSectionRow[] {
  if (!args.groupByHost) {
    const visibleHostIds = getVisibleSidebarHostIds(
      args.visibleWorkspaceHostIds,
      args.workspaceHostScope
    )
    if (!visibleHostIds) {
      return [...args.rows]
    }
    if (visibleHostIds.length === 1) {
      return localizeRowsToHost(args.rows, visibleHostIds[0])
    }
    return args.rows.map((row) =>
      row.type === 'header' && row.hostRepos
        ? localizeProjectHeaderToShownHosts(row, visibleHostIds, args.defaultHostId)
        : row
    )
  }

  // Merged-away hosts (each Orca Cloud sandbox after the first) share their shown host's section.
  const resolveHost = createHostSectionResolver(args.hostOptions)
  const sectionHostOf = (row: Row): ExecutionHostId | null => {
    const hostId = getRowHostId(row, args.defaultHostId)
    return hostId && resolveHost ? resolveHost(hostId) : hostId
  }
  const hostOptionsById = new Map(args.hostOptions.map((host) => [host.id, host]))
  const rowsByHostId = new Map<ExecutionHostId, Row[]>()
  const globalRows: Row[] = []
  // A nested child stays in its lineage root's section, even when it runs on another machine.
  let lineageRootHostId: ExecutionHostId | null = null
  for (const row of args.rows) {
    // The host header replaces the flat plan's Pinned/All lane headers.
    if (row.type === 'header') {
      continue
    }
    const ownHostId = sectionHostOf(row)
    if ((row.type === 'item' || row.type === 'folder-workspace') && row.depth === 0) {
      lineageRootHostId = ownHostId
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

  const counts = resolveHost
    ? sumCountsBySection(args.hostWorkspaceCounts, resolveHost)
    : args.hostWorkspaceCounts
  const hasSection = (hostId: ExecutionHostId) =>
    rowsByHostId.has(hostId) || (counts?.get(hostId) ?? 0) > 0
  const hostOrder: ExecutionHostId[] = []
  for (const host of args.hostOptions) {
    if (hasSection(host.id) && !host.mergedIntoHostId) {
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
      compatibility: host.compatibility,
      ...(host.blockedReason ? { blockedReason: host.blockedReason } : {}),
      ...(host.vmState ? { vmState: host.vmState } : {}),
      connectionStatus: host.connectionStatus,
      collapsed,
      count: counts?.get(hostId) ?? countWorkspaceRows(hostRows)
    })
    if (!collapsed) {
      result.push(
        ...hostRows.map((row): Row =>
          // The enclosing host header already names the owner, unless a nested child runs elsewhere.
          'hostContextLabel' in row && row.hostContextLabel && sectionHostOf(row) === hostId
            ? { ...row, hostContextLabel: undefined }
            : row
        )
      )
    }
  }

  return result
}
