import { getRepoExecutionHostId } from '../../execution-host/execution-host'
import { getHostContextLabel } from '../../worktree/row-display/host-context-labels'
import type { Repo } from '../../repository/repo-types'
import type { WorktreeOccurrencePlan } from '../lineage/worktree-occurrence-plan'
import type { WorkspaceStatusDefinition, Worktree } from '../../worktree/types'
import { LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from '../../execution-host/execution-host'
import { getWorkspaceStatusFromGroupKey } from '../../workspace/status/workspace-statuses'
import type { PRGroupKey } from '../../workspace-view/workspace-pr-groups'
import type { NoticeHostContext } from '../hosts/host-labels'
import {
  getHostWorktreeIds,
  getLaneHostWorktreeScope,
  getMixedHostContextLabels,
  getProjectHeaderHostRepos
} from '../hosts/host-labels'
import type { OrderedGroupEntry, WorktreeGroupEntry } from './worktree-group-entry'
import type { RenderableFolderWorkspace } from '../folders/folder-workspace-lanes'
import type { ProjectGroupingIndex } from './project-section-grouping'
import {
  appendWorktreeRows,
  buildImportedWorktreesCardRow,
  buildNewExternalWorktreesInboxRow,
  buildPendingCreationRow
} from './row-builders'
import type {
  ImportedWorktreesCardCandidate,
  NewExternalWorktreesInboxCandidate,
  PendingCreationRef,
  GroupHeaderRow,
  RepoOfWorktree,
  Row,
  WorktreeGroupBy
} from '../row-types'

/** Everything section emission reads that stays fixed for one planSidebarRows call. */
export type SectionAppendContext = {
  result: Row[]
  groupBy: WorktreeGroupBy
  collapsedGroups: Set<string>
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  repoMap: Map<string, Repo>
  repoOf: RepoOfWorktree
  defaultHostId: ExecutionHostId
  hostLabelById: ReadonlyMap<string, string> | undefined
  projectIndex: ProjectGroupingIndex | null
  importedById: ReadonlyMap<string, ImportedWorktreesCardCandidate[]>
  inboxById: ReadonlyMap<string, NewExternalWorktreesInboxCandidate[]>
  pendingByRepo: ReadonlyMap<string, PendingCreationRef[]>
  mixedWorktreeHostContextLabels: Map<string, string> | undefined
  noticeHostContextLabelByRepoId: Map<string, NoticeHostContext> | undefined
  occurrencePlan: WorktreeOccurrencePlan<Worktree>
  folderPairByIdentity?: ReadonlyMap<string, RenderableFolderWorkspace>
}

const EMPTY_REPOS: readonly Repo[] = []

function getProjectHeaderHostScope(
  ctx: SectionAppendContext,
  group: WorktreeGroupEntry,
  noticeRepoOf: (repoId: string) => readonly Repo[]
): Pick<GroupHeaderRow, 'hostRepos' | 'hostWorktreeCounts' | 'hostWorktreeIds'> | undefined {
  const hostRepos = getProjectHeaderHostRepos({
    group,
    repoMap: ctx.repoMap,
    repoOf: ctx.repoOf,
    noticeRepoOf,
    hasPendingCreation:
      ctx.pendingByRepo.size > 0 ? (repoId) => ctx.pendingByRepo.has(repoId) : () => false,
    defaultHostId: ctx.defaultHostId
  })
  if (!hostRepos) {
    return undefined
  }
  const hostWorktreeIds = getHostWorktreeIds(group.items, ctx.repoOf, ctx.defaultHostId)
  let hostWorktreeCounts: Map<ExecutionHostId, number> | undefined
  if (hostWorktreeIds) {
    hostWorktreeCounts = new Map()
    for (const [hostId, ids] of hostWorktreeIds) {
      hostWorktreeCounts.set(hostId, ids.length)
    }
  }
  return {
    hostRepos,
    hostWorktreeCounts,
    hostWorktreeIds
  }
}

export function appendOrderedGroups(
  ctx: SectionAppendContext,
  groupsToAppend: OrderedGroupEntry[],
  projectGroupDepth = 0
): void {
  const {
    result,
    groupBy,
    collapsedGroups,
    workspaceStatuses,
    repoMap,
    repoOf,
    defaultHostId,
    hostLabelById,
    projectIndex,
    importedById,
    inboxById,
    pendingByRepo,
    mixedWorktreeHostContextLabels,
    occurrencePlan
  } = ctx
  const hasNotices = importedById.size > 0 || inboxById.size > 0
  const hasNoticesOrPending = hasNotices || pendingByRepo.size > 0
  const noticeRepoOf = hasNotices
    ? (repoId: string) =>
        [...(importedById.get(repoId) ?? []), ...(inboxById.get(repoId) ?? [])].map(
          ({ repo }) => repo
        )
    : () => EMPTY_REPOS
  for (const [key, group] of groupsToAppend) {
    const isCollapsed = collapsedGroups.has(key)
    const repo = group.repo
    const folderPairs = group.folderWorkspaces ?? []
    let header: GroupHeaderRow
    if (groupBy === 'repo') {
      const hostScope = getProjectHeaderHostScope(ctx, group, noticeRepoOf)
      header = {
        type: 'header',
        key,
        label: group.label,
        count: group.items.length,
        icon: { kind: 'project' },
        repo,
        projectGroupDepth
      }
      if (hostScope) {
        header.hostRepos = hostScope.hostRepos
        header.hostWorktreeCounts = hostScope.hostWorktreeCounts
        header.hostWorktreeIds = hostScope.hostWorktreeIds
      } else if (isCollapsed) {
        header.worktreeIds = group.items.map((worktree) => worktree.id)
      }
      const orphanRepoId =
        repo === undefined && group.repoIds.size === 1 ? [...group.repoIds][0] : undefined
      // A retained catalog project/setup still backs the section, so it is not an orphan to prune.
      const orphanHasCatalogSetup =
        orphanRepoId !== undefined && projectIndex?.setupByRepoId.has(orphanRepoId)
      if (orphanRepoId !== undefined && !orphanHasCatalogSetup) {
        header.orphanRepoId = orphanRepoId
        header.worktreeIds = group.items.map((worktree) => worktree.id)
        // Unstamped rows are local, matching the removal filter; only explicit stamps name a host.
        const orphanHostIds = getHostWorktreeIds(group.items, repoOf, LOCAL_EXECUTION_HOST_ID)
        if (orphanHostIds) {
          header.hostWorktreeIds = orphanHostIds
          if (orphanHostIds.size === 1) {
            header.hostId = [...orphanHostIds.keys()][0]
          }
        }
      }
    } else if (groupBy === 'workspace-status') {
      const workspaceStatus =
        getWorkspaceStatusFromGroupKey(key, workspaceStatuses) ??
        workspaceStatuses[0]?.id ??
        'in-progress'
      const definition = workspaceStatuses.find((status) => status.id === workspaceStatus)
      header = {
        type: 'header',
        key,
        label: definition?.label ?? workspaceStatus,
        count: group.items.length + folderPairs.length,
        icon: { kind: 'workspace-status', status: workspaceStatus },
        ...getLaneHostWorktreeScope(group.items, folderPairs, repoOf, defaultHostId),
        worktreeIds: group.items.map((worktree) => worktree.id)
      }
    } else {
      const prGroup = key.replace(/^pr:/, '') as PRGroupKey
      header = {
        type: 'header',
        key,
        count: group.items.length + folderPairs.length,
        icon: { kind: 'pr-status', prGroup },
        ...getLaneHostWorktreeScope(group.items, folderPairs, repoOf, defaultHostId),
        worktreeIds: group.items.map((worktree) => worktree.id)
      }
    }

    result.push(header)
    if (!isCollapsed) {
      if (groupBy === 'repo' && hasNoticesOrPending) {
        const repoIds =
          group.repoIds.size > 0
            ? [...group.repoIds]
            : repo
              ? [repo.id]
              : key.startsWith('repo:')
                ? [key.slice('repo:'.length)]
                : []
        const noticeContext = (repo: Repo): NoticeHostContext | undefined => {
          const context = ctx.noticeHostContextLabelByRepoId?.get(repo.id)
          const hostId = getRepoExecutionHostId(repo)
          if (context?.hostId === hostId) {
            return context
          }
          return context || (header.hostRepos?.size ?? 0) > 1
            ? { label: getHostContextLabel(hostId, { hostLabelById }), hostId }
            : undefined
        }
        for (const repoId of repoIds) {
          for (const candidate of importedById.get(repoId) ?? []) {
            result.push(buildImportedWorktreesCardRow(candidate, noticeContext(candidate.repo)))
          }
        }
        for (const repoId of repoIds) {
          for (const candidate of inboxById.get(repoId) ?? []) {
            result.push(buildNewExternalWorktreesInboxRow(candidate, noticeContext(candidate.repo)))
          }
        }
        // Place in-progress creates atop their own repo so the workspace appears where it will land.
        for (const repoId of repoIds) {
          for (const creation of pendingByRepo.get(repoId) ?? []) {
            result.push(buildPendingCreationRow(creation, repoMap))
          }
        }
      }
      const hostContextLabelByRepoId =
        groupBy === 'repo'
          ? getMixedHostContextLabels(group, repoMap, projectIndex, hostLabelById)
          : undefined
      appendWorktreeRows(result, repoOf, occurrencePlan, {
        collapsedGroups,
        groupDepth: projectGroupDepth,
        sectionKey: key,
        hostContextLabelByRepoId,
        hostContextLabelByWorktreeIdentity: mixedWorktreeHostContextLabels,
        folderPairByIdentity: ctx.folderPairByIdentity
      })
    }
  }
}
