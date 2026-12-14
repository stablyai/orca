import {
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  getSshTargetIdForExecutionHost,
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import { buildExecutionHostRegistry } from '../../execution-host/execution-host-registry'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import type { Repo } from '../../repository/repo-types'
import {
  getWorktreeHostIdentity,
  type HostScopedWorktreeKey
} from '../../worktree/host-qualified-identity'
import type { Worktree } from '../../worktree/types'
import type { HostSectionOption } from '../hosts/host-section-rows'
import type { SidebarFeedDomains } from './sidebar-feed-domains'
import type { SidebarFeedView } from './sidebar-feed-rows'
import {
  readFeedPairedServerRow,
  readFeedWorkspaceRow,
  type SidebarFeedWorkspace
} from './sidebar-feed-worktrees'
import { sortWorktreesByStamps } from '../sorting/smart-sort'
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
  repoOf: (
    worktree: Pick<Worktree, 'repoId' | 'hostId' | 'runtimeOwnerEnvironmentId'>
  ) => Repo | undefined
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

/**
 * Group membership for a stamped host uses only that host's registration.
 * When a host-matching resolver is supplied, its miss stays unknown (no repoMap fallback).
 */
export function resolveHostMatchingGroupRepo(
  worktree: Pick<Worktree, 'repoId' | 'hostId' | 'runtimeOwnerEnvironmentId'>,
  inputs: {
    repoMap: ReadonlyMap<string, Repo>
    repoOf?: (
      worktree: Pick<Worktree, 'repoId' | 'hostId' | 'runtimeOwnerEnvironmentId'>
    ) => Repo | undefined
  }
): Repo | undefined {
  return inputs.repoOf ? inputs.repoOf(worktree) : inputs.repoMap.get(worktree.repoId)
}

/** Group for a pending creation; prefer the creation's execution host when set. */
export function projectGroupIdOfPendingCreation(
  ref: { repoId: string; executionHostId?: string },
  inputs: {
    repoMap: ReadonlyMap<string, Repo>
    repoOf?: (
      worktree: Pick<Worktree, 'repoId' | 'hostId' | 'runtimeOwnerEnvironmentId'>
    ) => Repo | undefined
  }
): string | null | undefined {
  const repo = resolveHostMatchingGroupRepo(
    {
      repoId: ref.repoId,
      hostId: (ref.executionHostId as Worktree['hostId']) ?? null,
      runtimeOwnerEnvironmentId: null
    },
    inputs
  )
  return repo ? (repo.projectGroupId ?? null) : undefined
}

/**
 * Group membership for a stamped host uses only that host's registration.
 * Unstamped rows keep the one-per-id fallback; a missing host registration stays unknown.
 * Nested SSH workspaces under a runtime also match that runtime's registration.
 */
export function createHostMatchingRepoOf(
  repos: readonly Repo[],
  repoMap: ReadonlyMap<string, Repo>
): SidebarFeedIndex['repoOf'] {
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
  return (worktree) => {
    if (worktree.hostId == null) {
      return repoMap.get(worktree.repoId)
    }
    const exact = reposByHost.get(worktree.hostId)?.get(worktree.repoId)
    if (exact) {
      return exact
    }
    const ownerEnv = worktree.runtimeOwnerEnvironmentId?.trim()
    if (!ownerEnv) {
      return undefined
    }
    const ownerRepo = reposByHost.get(toRuntimeExecutionHostId(ownerEnv))?.get(worktree.repoId)
    if (!ownerRepo) {
      return undefined
    }
    const stamped = parseExecutionHostId(worktree.hostId)
    // Nested SSH under the runtime owner: workspace is ssh:S, repo is runtime:E + connectionId S.
    if (stamped?.kind === 'ssh') {
      return getRepoSshConnectionId(ownerRepo) === stamped.targetId ? ownerRepo : undefined
    }
    return undefined
  }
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
    index.worktrees.filter((worktree) => !worktree.isArchived),
    sortBy,
    index.repoMap
  ).map(getWorktreeHostIdentity)
}

/** Keep prior Recent stamps for existing rows during project recency hold; new rows retain live stamps. */
export function withHeldProjectRecency(
  live: SidebarFeedIndex,
  heldFrom: SidebarFeedIndex
): SidebarFeedIndex {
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
  return changed ? { ...live, worktrees } : live
}
