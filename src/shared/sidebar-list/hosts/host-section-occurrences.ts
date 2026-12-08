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
