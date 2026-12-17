import {
  getRepoExecutionHostIdOrDefault,
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type { Repo } from '../../repository/repo-types'
import type {
  ImportedWorktreesCardCandidate,
  NewExternalWorktreesInboxCandidate,
  PendingCreationRef,
  RepoOfWorktree,
  WorktreeGroupBy
} from '../row-types'
import { getNoticeHostContextLabels, type NoticeHostContext } from '../hosts/host-labels'
import { getHostWorktreeIds } from '../hosts/host-worktree-scope'
import type { ProjectGroupingIndex } from './project-section-grouping'
import type { OrderedGroupEntry, WorktreeGroupEntry } from './worktree-group-entry'

/** One host's registration of a logical project and the rows/actions it owns. */
export type SidebarHostPlacement = {
  hostId: ExecutionHostId
  /** This project's own registration on this host; absent when rows resolve through a fallback host. */
  repo?: Repo
  worktreeIds: readonly string[]
  worktreeCount: number
  pendingCreationRepoIds: readonly string[]
  noticeRepoIds: readonly string[]
}

/** A logical project: its registrations across hosts stay under one node. */
export type SidebarProjectNode = {
  projectKey: string
  label: string
  anchorRepo?: Repo
  anchorHostId: ExecutionHostId
  repoIds: ReadonlySet<string>
  hostPlacements: ReadonlyMap<ExecutionHostId, SidebarHostPlacement>
}

function addByHost<T>(map: Map<ExecutionHostId, T[]>, hostId: ExecutionHostId, value: T): void {
  const list = map.get(hostId)
  if (list) {
    list.push(value)
  } else {
    map.set(hostId, [value])
  }
}

export function buildSidebarProjectNode(args: {
  projectKey: string
  label: string
  group: WorktreeGroupEntry
  repoMap: ReadonlyMap<string, Repo>
  repoOf: RepoOfWorktree
  noticeRepoOf: (repoId: string) => readonly Repo[]
  hasPendingCreation: (repoId: string) => boolean
  defaultHostId: ExecutionHostId
}): SidebarProjectNode {
  const { group, defaultHostId } = args
  const hostOf = (repo: Repo | undefined): ExecutionHostId =>
    getRepoExecutionHostIdOrDefault(repo, defaultHostId)
  const anchorHostId = hostOf(group.repo)
  const registrations: Repo[] = group.repo ? [group.repo] : []
  const worktreeIdsByHost = getHostWorktreeIds(group.items, args.repoOf, defaultHostId)
  const placementHostIds = new Set<ExecutionHostId>(worktreeIdsByHost?.keys() ?? [])
  for (const worktree of group.items) {
    const repo = args.repoOf(worktree)
    placementHostIds.add(getWorktreeExecutionHostId(worktree, repo, defaultHostId))
    if (repo) {
      registrations.push(repo)
    }
  }
  const pendingCreationRepoIdsByHost = new Map<ExecutionHostId, string[]>()
  const noticeRepoIdsByHost = new Map<ExecutionHostId, string[]>()
  const projectRepoIds = new Set(group.repoIds)
  if (group.repo) {
    projectRepoIds.add(group.repo.id)
  }
  for (const repoId of group.repoIds) {
    const repo = args.repoMap.get(repoId)
    if (repo) {
      registrations.push(repo)
      // Pending rows resolve their repo by id, so they land on that registration's host.
      if (args.hasPendingCreation(repoId)) {
        const hostId = hostOf(repo)
        placementHostIds.add(hostId)
        addByHost(pendingCreationRepoIdsByHost, hostId, repoId)
      }
    }
    for (const noticeRepo of args.noticeRepoOf(repoId)) {
      registrations.push(noticeRepo)
      const hostId = hostOf(noticeRepo)
      placementHostIds.add(hostId)
      addByHost(noticeRepoIdsByHost, hostId, repoId)
    }
  }
  const hostPlacements = new Map<ExecutionHostId, SidebarHostPlacement>()
  for (const hostId of placementHostIds) {
    // Only this project's own registration on this host: another host's would act on that host,
    // and another project's (a lineage child shown here) would act on that project.
    const repo = registrations.find(
      (candidate) => hostOf(candidate) === hostId && projectRepoIds.has(candidate.id)
    )
    const worktreeIds = worktreeIdsByHost?.get(hostId) ?? []
    hostPlacements.set(hostId, {
      hostId,
      ...(repo ? { repo } : {}),
      worktreeIds,
      worktreeCount: worktreeIds.length,
      pendingCreationRepoIds: pendingCreationRepoIdsByHost.get(hostId) ?? [],
      noticeRepoIds: noticeRepoIdsByHost.get(hostId) ?? []
    })
  }
  return {
    projectKey: args.projectKey,
    label: args.label,
    anchorRepo: group.repo,
    anchorHostId,
    repoIds: projectRepoIds,
    hostPlacements
  }
}

const EMPTY_NOTICE_REPOS: readonly Repo[] = []

/** Builds the logical project nodes once per plan, keyed by the repo-grouping section key. */
export function buildSidebarProjectNodes(
  inputs: {
    groupBy: WorktreeGroupBy
    repoMap: ReadonlyMap<string, Repo>
    importedWorktreesByRepo: ReadonlyMap<string, ImportedWorktreesCardCandidate>
    newExternalWorktreesInboxByRepo: ReadonlyMap<string, NewExternalWorktreesInboxCandidate>
    defaultHostId: ExecutionHostId
  },
  orderedGroups: readonly OrderedGroupEntry[],
  repoOf: RepoOfWorktree,
  pendingByRepo: ReadonlyMap<string, PendingCreationRef[]>
): ReadonlyMap<string, SidebarProjectNode> {
  const nodes = new Map<string, SidebarProjectNode>()
  if (inputs.groupBy !== 'repo') {
    return nodes
  }
  const hasNoticeRepos =
    inputs.importedWorktreesByRepo.size > 0 || inputs.newExternalWorktreesInboxByRepo.size > 0
  const noticeRepoOf = hasNoticeRepos
    ? (repoId: string): readonly Repo[] => {
        const imported = inputs.importedWorktreesByRepo.get(repoId)?.repo
        const inbox = inputs.newExternalWorktreesInboxByRepo.get(repoId)?.repo
        if (imported && inbox) {
          return [imported, inbox]
        }
        if (imported) {
          return [imported]
        }
        return inbox ? [inbox] : EMPTY_NOTICE_REPOS
      }
    : () => EMPTY_NOTICE_REPOS
  const hasPendingCreation = (repoId: string): boolean => pendingByRepo.has(repoId)
  for (const [key, group] of orderedGroups) {
    nodes.set(
      key,
      buildSidebarProjectNode({
        projectKey: key,
        label: group.label,
        group,
        repoMap: inputs.repoMap,
        repoOf,
        noticeRepoOf,
        hasPendingCreation,
        defaultHostId: inputs.defaultHostId
      })
    )
  }
  return nodes
}

export function buildNoticeHostContextLabelByRepoId(args: {
  importedWorktreesByRepo: ReadonlyMap<string, ImportedWorktreesCardCandidate>
  newExternalWorktreesInboxByRepo: ReadonlyMap<string, NewExternalWorktreesInboxCandidate>
  repoMap: Map<string, Repo>
  projectIndex: ProjectGroupingIndex | null
  hostLabelById: ReadonlyMap<string, string> | undefined
}): Map<string, NoticeHostContext> | undefined {
  if (args.importedWorktreesByRepo.size === 0 && args.newExternalWorktreesInboxByRepo.size === 0) {
    return undefined
  }
  const noticeRepoIds = new Set<string>([
    ...args.importedWorktreesByRepo.keys(),
    ...args.newExternalWorktreesInboxByRepo.keys()
  ])
  return getNoticeHostContextLabels(
    noticeRepoIds,
    args.repoMap.keys(),
    args.repoMap,
    args.projectIndex,
    args.hostLabelById
  )
}

export function isMultiHostProjectNode(node: SidebarProjectNode): boolean {
  return node.hostPlacements.size > 1
}

/** Per-host registrations only once rows are ambiguous across hosts; single-host sections omit them. */
export function getProjectNodeHostRepos(
  node: SidebarProjectNode
): Map<ExecutionHostId, Repo> | undefined {
  const hasForeignHost = [...node.hostPlacements.keys()].some(
    (hostId) => hostId !== node.anchorHostId
  )
  if (!hasForeignHost) {
    return undefined
  }
  const hostRepos = new Map<ExecutionHostId, Repo>()
  for (const placement of node.hostPlacements.values()) {
    if (placement.repo) {
      hostRepos.set(placement.hostId, placement.repo)
    }
  }
  return hostRepos.size > 0 ? hostRepos : undefined
}

export function getProjectNodeHostWorktreeScope(node: SidebarProjectNode): {
  hostWorktreeCounts: Map<ExecutionHostId, number> | undefined
  hostWorktreeIds: Map<ExecutionHostId, string[]> | undefined
} {
  let hostWorktreeIds: Map<ExecutionHostId, string[]> | undefined
  let hostWorktreeCounts: Map<ExecutionHostId, number> | undefined
  for (const placement of node.hostPlacements.values()) {
    if (placement.worktreeCount === 0) {
      continue
    }
    hostWorktreeIds ??= new Map()
    hostWorktreeCounts ??= new Map()
    hostWorktreeIds.set(placement.hostId, [...placement.worktreeIds])
    hostWorktreeCounts.set(placement.hostId, placement.worktreeCount)
  }
  return { hostWorktreeCounts, hostWorktreeIds }
}
