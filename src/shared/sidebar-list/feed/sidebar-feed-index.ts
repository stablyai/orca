import {
  getRepoExecutionHostId,
  getSshTargetIdForExecutionHost,
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import { buildExecutionHostRegistry } from '../../execution-host/execution-host-registry'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceHostIdentity } from '../../folder-workspaces/folder-workspace-worktree'
import type { Repo } from '../../repository/repo-types'
import {
  getWorktreeHostIdentity,
  type HostScopedWorktreeKey
} from '../../worktree/host-qualified-identity'
import type { WorkspaceStatusDefinition, Worktree } from '../../worktree/types'
import { getWorkspaceStatusOnHost } from '../../workspace-view/workspace-row-filters'
import type { HostSectionOption } from '../hosts/host-section-rows'
import type { SidebarFeedDomains } from './sidebar-feed-domains'
import type { SidebarFeedView } from './sidebar-feed-rows'
import {
  readFeedPairedServerRow,
  readFeedWorkspaceRow,
  type SidebarFeedWorkspace
} from './sidebar-feed-worktrees'
import { sortWorktreesByStamps } from '../sorting/smart-sort'
import { getFolderWorkspaceSortRow } from '../folders/folder-workspace-order'
import { recencyRankedDoneRows, type StatusLaneView } from '../sorting/done-lane-recency'
import type { WorkspaceSortBy as SortBy } from '../../workspace-view/workspace-row-sort'
import type { PairedServerWorkspaceRow } from '../feed-facts/paired-server-rows'
import type { WorkspaceRow } from '../feed-facts/workspace-rows'
import {
  resolveFeedLineageParentIdentities,
  type FeedLineagePolicy
} from './sidebar-feed-lineage-parents'
import type { SidebarLineageParentIdentities } from '../lineage/worktree-lineage-projection'

// By row object: a feed snapshot keeps an unchanged row's object, so only a changed row is read again.
type FeedRow = WorkspaceRow | PairedServerWorkspaceRow
const workspaceByRow = new WeakMap<
  FeedRow,
  { identity: string | undefined; read: SidebarFeedWorkspace | null }
>()

/** `identity`: the key a host's own row is listed under; a paired server's row carries its own. */
function readRemembered(
  row: FeedRow,
  read: () => SidebarFeedWorkspace | null,
  identity?: string
): SidebarFeedWorkspace | null {
  const remembered = workspaceByRow.get(row)
  if (remembered && remembered.identity === identity) {
    return remembered.read
  }
  const next = read()
  workspaceByRow.set(row, { identity, read: next })
  return next
}

function readFeedWorkspaces(domains: SidebarFeedDomains): SidebarFeedWorkspace[] {
  return [
    ...[...domains.workspaces].flatMap(
      ([identity, row]) =>
        readRemembered(row, () => readFeedWorkspaceRow(identity, row), identity) ?? []
    ),
    ...[...domains.pairedServerRows.values()].flatMap(
      (row) => readRemembered(row, () => readFeedPairedServerRow(row)) ?? []
    )
  ]
}

/** This desktop's own device id on each paired server, by environment id. */
export function feedPairedDeviceIdsByEnvironment(
  domains: Pick<SidebarFeedDomains, 'pairedServerHosts'>
): Map<string, string> {
  return new Map(
    [...domains.pairedServerHosts].flatMap(([hostId, { host }]) => {
      const environmentId = parseExecutionHostId(hostId)
      return environmentId?.kind === 'runtime' && host?.pairedDeviceId
        ? [[environmentId.environmentId, host.pairedDeviceId] as const]
        : []
    })
  )
}

/** The host sections a feed reader lists, labelled from the feed's SSH and paired-server facts. */
export function buildFeedHostOptions(
  domains: SidebarFeedDomains,
  repos: readonly Repo[],
  view: SidebarFeedView
): HostSectionOption[] {
  const servers = [...domains.pairedServerHosts].flatMap(([hostId, { host }]) => {
    const parsed = parseExecutionHostId(hostId)
    return parsed?.kind === 'runtime' && host ? [{ parsed, host }] : []
  })
  const focused = parseExecutionHostId(view.defaultHostId)
  return buildExecutionHostRegistry({
    repos,
    settings: {
      activeRuntimeEnvironmentId: focused?.kind === 'runtime' ? focused.environmentId : null
    },
    sshTargetLabels: new Map(
      Object.entries(domains.desktop?.sshHosts ?? {}).flatMap(([hostId, host]) => {
        const targetId = getSshTargetIdForExecutionHost(hostId)
        return targetId ? [[targetId, host.label] as const] : []
      })
    ),
    runtimeEnvironments: servers.map(({ parsed, host }) => ({
      id: parsed.environmentId,
      name: host.label
    })),
    hostLabelOverrides: view.hostLabelOverrides,
    localHostLabel: view.localHostLabel,
    localHostLabelIsDefault: true
  })
}

/** The feed's workspaces indexed the way the builder reads them; one read serves order and plan. */
export type SidebarFeedIndex = {
  workspaces: SidebarFeedWorkspace[]
  /** Every git workspace, archived ones included; folder rows are listed apart. */
  worktrees: Worktree[]
  folderWorkspaces: FolderWorkspace[]
  /** By repo id, for what is one per project (sections, labels); one host's registration wins. */
  repoMap: Map<string, Repo>
  /** The registration a workspace belongs to; the same repo id may be registered on several hosts. */
  repoOf: (worktree: Pick<Worktree, 'repoId' | 'hostId'>) => Repo | undefined
  /** Nesting parents over every store, set only while some row carries a cross-store record. */
  lineageParentIdentities: SidebarLineageParentIdentities | undefined
}

/** Prefer the row host’s registration; missing same-ID registrations use repoMap fallback like the window. */
function repoOfWorktree(
  repoMap: ReadonlyMap<string, Repo>,
  reposByHost: ReadonlyMap<ExecutionHostId, ReadonlyMap<string, Repo>>,
  worktree: Pick<Worktree, 'repoId' | 'hostId'>
): Repo | undefined {
  // An unqualified row is a local one whose metadata names no host (workspace-rows.ts).
  const hostId = worktree.hostId ?? LOCAL_EXECUTION_HOST_ID
  return reposByHost.get(hostId)?.get(worktree.repoId) ?? repoMap.get(worktree.repoId)
}

/** Each row's own host's registration, for lists whose repoMap keeps one registration per id. */
/** A registered feed workspace's host (its stamp, else its registration's, else the focused host); null when its project is not registered. */
export function feedWorktreeHostId(
  index: Pick<SidebarFeedIndex, 'repoOf'>,
  worktree: Worktree,
  defaultHostId: ExecutionHostId
): ExecutionHostId | null {
  const repo = index.repoOf(worktree)
  return repo ? getWorktreeExecutionHostId(worktree, repo, defaultHostId) : null
}

/** The status `worktree` is filed under on its own host. */
export function feedWorktreeStatus(
  index: Pick<SidebarFeedIndex, 'repoOf'>,
  worktree: Worktree,
  defaultHostId: ExecutionHostId,
  statuses: readonly WorkspaceStatusDefinition[]
): string {
  const hostId = feedWorktreeHostId(index, worktree, defaultHostId)
  return getWorkspaceStatusOnHost(worktree, hostId, statuses)
}

export function createHostScopedRepoOf(
  repos: readonly Repo[],
  repoMap: ReadonlyMap<string, Repo>
): SidebarFeedIndex['repoOf'] {
  let needsHostMap = false
  for (const repo of repos) {
    if (repoMap.get(repo.id) !== repo) {
      needsHostMap = true
      break
    }
  }
  if (!needsHostMap) {
    return (worktree) => repoMap.get(worktree.repoId)
  }
  const reposByHost = new Map<ExecutionHostId, Map<string, Repo>>()
  for (const repo of repos) {
    const hostId = getRepoExecutionHostId(repo)
    let byId = reposByHost.get(hostId)
    if (!byId) {
      byId = new Map()
      reposByHost.set(hostId, byId)
    }
    byId.set(repo.id, repo)
  }
  return (worktree) => repoOfWorktree(repoMap, reposByHost, worktree)
}

export function indexSidebarFeed(
  domains: SidebarFeedDomains,
  repos: readonly Repo[],
  lineagePolicy: FeedLineagePolicy = {}
): SidebarFeedIndex {
  const workspaces = readFeedWorkspaces(domains)
  const repoMap = new Map(repos.map((repo) => [repo.id, repo]))
  return {
    workspaces,
    worktrees: workspaces.flatMap((entry) => (entry.folderWorkspace ? [] : [entry.worktree])),
    folderWorkspaces: workspaces.flatMap((entry) => entry.folderWorkspace ?? []),
    repoMap,
    repoOf: createHostScopedRepoOf(repos, repoMap),
    lineageParentIdentities: resolveFeedLineageParentIdentities(domains, workspaces, lineagePolicy)
  }
}

/** Host identities in the owning hosts' stamp order for the sort mode; reads no clock. */
export function rankSidebarFeedWorktrees(
  index: SidebarFeedIndex,
  sortBy: SortBy
): HostScopedWorktreeKey[] {
  return sortWorktreesByStamps(
    [
      ...index.worktrees.filter((worktree) => !worktree.isArchived),
      ...index.folderWorkspaces.map(getFolderWorkspaceSortRow)
    ],
    sortBy,
    index.repoMap
  ).map(getWorktreeHostIdentity)
}

/** The Done lane's own order, apart from the rank above; see planSidebarRows' doneLaneOrder. */
export function rankSidebarFeedDoneLane(
  index: SidebarFeedIndex,
  view: StatusLaneView
): HostScopedWorktreeKey[] {
  return sortWorktreesByStamps(
    recencyRankedDoneRows(index.worktrees, view),
    'recent',
    index.repoMap
  ).map(getWorktreeHostIdentity)
}

/** The rows whose stamps rank projects and groups under Recent order. */
export type ProjectRecencyRows = Pick<SidebarFeedIndex, 'worktrees'> & {
  folderWorkspaces?: readonly FolderWorkspace[]
}

/** Rows that arrive during a hold join it at their first-seen stamps, so later activity can't move them. */
export function withHeldArrivals<T extends ProjectRecencyRows>(heldFrom: T, live: T): T {
  const known = new Set(heldFrom.worktrees.map(getWorktreeHostIdentity))
  const arrivals = live.worktrees.filter(
    (worktree) => !known.has(getWorktreeHostIdentity(worktree))
  )
  const knownFolders = new Set(heldFrom.folderWorkspaces?.map(getFolderWorkspaceHostIdentity))
  const folderArrivals = (live.folderWorkspaces ?? []).filter(
    (folder) => !knownFolders.has(getFolderWorkspaceHostIdentity(folder))
  )
  return arrivals.length === 0 && folderArrivals.length === 0
    ? heldFrom
    : {
        ...heldFrom,
        worktrees: [...heldFrom.worktrees, ...arrivals],
        folderWorkspaces: [...(heldFrom.folderWorkspaces ?? []), ...folderArrivals]
      }
}

/** Keep the held snapshot's Recent stamps during project recency hold; rows outside it retain live stamps. */
export function withHeldProjectRecency<T extends ProjectRecencyRows>(live: T, heldFrom: T): T {
  const heldAt = new Map(
    heldFrom.worktrees.map((worktree) => [
      getWorktreeHostIdentity(worktree),
      worktree.lastActivityAt
    ])
  )
  let changed = false
  const worktrees = live.worktrees.map((worktree) => {
    const lastActivityAt = heldAt.get(getWorktreeHostIdentity(worktree)) ?? worktree.lastActivityAt
    if (lastActivityAt === worktree.lastActivityAt) {
      return worktree
    }
    changed = true
    return { ...worktree, lastActivityAt }
  })
  const heldFolderAt = new Map(
    heldFrom.folderWorkspaces?.map((folder) => [
      getFolderWorkspaceHostIdentity(folder),
      folder.lastActivityAt
    ])
  )
  const folderWorkspaces = live.folderWorkspaces?.map((folder) => {
    const lastActivityAt =
      heldFolderAt.get(getFolderWorkspaceHostIdentity(folder)) ?? folder.lastActivityAt
    if (lastActivityAt === folder.lastActivityAt) {
      return folder
    }
    changed = true
    return { ...folder, lastActivityAt }
  })
  return changed ? { ...live, worktrees, ...(folderWorkspaces && { folderWorkspaces }) } : live
}
