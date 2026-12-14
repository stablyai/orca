/* eslint-disable max-lines -- Why: feed planner keeps filter, group, and nest wiring together so host/project-window scope stays one behavior surface. */
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  normalizeExecutionHostOrder,
  type ExecutionHostId,
  type ExecutionHostScope
} from '../../execution-host/execution-host'
import type { ProjectGroup } from '../../project/groups/project-group-types'
import { getLogicalRepoOrderRankById } from '../sections/project-section-order'
import type { ProjectSectionModel } from '../sections/project-section-grouping'
import type { Repo } from '../../repository/repo-types'
import type { ProjectOrderBy } from '../../ui-chrome/ui-chrome-types'
import { isWorkspaceOwnedBySomeoneElse } from '../../workspace-view/workspace-creator-visibility'
import { filterFeedPendingCreationsForGroupFilter } from './pending-creation-feed-filter'
import { indexFeedWorktrees } from './index-feed-worktrees'
import type { WorkspaceRowFilters } from '../../workspace-view/workspace-row-filters'
import type { WorkspaceSortBy as SortBy } from '../../workspace-view/workspace-row-sort'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import {
  hiddenProjectRowFacts,
  indexHiddenProjects,
  NO_HIDDEN_PROJECTS
} from '../../project/catalog/hidden-projects'
import {
  buildFeedHostOptions,
  createHostMatchingRepoOf,
  feedPairedDeviceIdsByEnvironment,
  feedWorktreeHostId,
  type SidebarFeedIndex
} from './sidebar-feed-index'
import type { WorkspaceStatusDefinition, Worktree } from '../../worktree/types'
import type { WorktreeLineage } from '../../worktree/lineage-types'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import { getEmptyProjectPlaceholderRepoIds } from '../catalog/empty-project-placeholder-repos'
import { getVisibleSidebarHostIdSet } from '../hosts/host-filtering'
import { orderHostSectionOptions } from '../hosts/host-section-order'
import type { HostSectionOption, HostSectionRow } from '../hosts/host-section-rows'
import type { PinnedWorktreeDisplayPolicy, Row, WorktreeGroupBy } from '../row-types'
import type { SidebarFeedWindowExtras } from '../sidebar-feed-extras'
import type { SidebarFeedDomains } from './sidebar-feed-domains'
import { planSidebarRows } from '../sidebar-row-plan'
import { sidebarFeedVisibleCatalog } from './sidebar-feed-visible-scope'
import {
  selectVisibleSidebarWorktrees,
  withoutBotListedWorktrees
} from '../selection/visible-worktrees'
import { isIdleWorkspaceActivity } from '../feed-facts/workspace-activity-facts'
import { prGroupOfReviewFact } from '../feed-facts/workspace-review-facts'
import { resolveFeedFolderScope } from '../project-window-folder-scope'
import {
  filterRepoCandidateMapForProjectWindow,
  filterReposForProjectWindow,
  scopeWorktreesForProjectWindow,
  type ProjectWindowScope
} from '../project-window-scope'
import { createPoppedOutOwnershipFilter } from '../windows/popped-out-workspace-filter'

/** The host's view settings a reader shows the list with; the host's own phone reads them off ui.get. */
export type SidebarFeedView = {
  groupBy: WorktreeGroupBy
  sortBy: SortBy
  projectOrderBy: ProjectOrderBy
  collapsedGroups: ReadonlySet<string>
  filters: WorkspaceRowFilters
  workspaceHostScope: ExecutionHostScope
  visibleWorkspaceHostIds: readonly ExecutionHostId[] | null
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
  /** The host the desktop has focused (its settings' active runtime), where unowned rows land. */
  defaultHostId: ExecutionHostId
  hostLabelOverrides: ReadonlyMap<ExecutionHostId, string>
  /** The listed host's name for itself when the user has not renamed it. */
  localHostLabel: string
  /** The desktop window's own saved host order, which it writes; a phone reads the host's. */
  workspaceHostOrder?: readonly ExecutionHostId[]
}

/** The catalog the feed does not carry: every host's repos (repo.list), groups and projects. */
export type SidebarFeedCatalog = {
  repos: readonly Repo[]
  projectGroups: readonly ProjectGroup[]
  projectGrouping: ProjectSectionModel
}

export type SidebarFeedRows = {
  visibleWorktrees: Worktree[]
  rows: Row[]
  sectionRows: HostSectionRow[]
  /** Row keys of every occurrence of the desktop's open workspace; a pinned duplicate shows twice. */
  activeRowKeys: ReadonlySet<string>
}

export type SidebarFeedPlan = {
  visibleWorktrees: Worktree[]
  plan: ReturnType<typeof planSidebarRows>
  worktreeMap: Map<string, Worktree>
  lineageById: Record<string, WorktreeLineage>
  placeholderRepoIds: Set<string>
  visibleProjectGroups: readonly ProjectGroup[]
  visibleFolderWorkspaces: readonly FolderWorkspace[]
  orderedHostOptions: HostSectionOption[]
  hostScoped: boolean
  projectWindowScope?: ProjectWindowScope
}

const NO_LINEAGE_MAP: Record<string, WorktreeLineage> = {}

/** Filters, groups and nests the feed's workspaces in `rankedIdentities` order; collapse comes after. */
export function planSidebarFeedRows(
  domains: SidebarFeedDomains,
  index: SidebarFeedIndex,
  catalog: SidebarFeedCatalog,
  view: SidebarFeedView,
  rankedIdentities: readonly string[],
  extras: SidebarFeedWindowExtras = {}
): SidebarFeedPlan {
  const { repos, projectGroups } = catalog
  const { defaultHostId, groupBy } = view
  const { workspaces, worktrees: allWorktrees, folderWorkspaces, repoMap } = index
  const byIdentity = new Map(workspaces.map((entry) => [entry.identity, entry]))
  const { worktreeMap, ancestorByIdentity, worktreesByRepo } = indexFeedWorktrees(allWorktrees)
  // Each row carries its own edge (sidebar-feed-worktrees.ts); an id-keyed map would keep one host's.
  const lineageById = NO_LINEAGE_MAP
  const retained = new Set(domains.retention?.retainedIds)
  const rankByIdentity = new Map(rankedIdentities.map((identity, rank) => [identity, rank]))
  const factsOf = (worktree: Worktree) => byIdentity.get(getWorktreeHostIdentity(worktree))?.facts
  const pairedDeviceIdsByEnvironment = feedPairedDeviceIdsByEnvironment(domains)
  const projectWindowScope = extras.projectWindowScope
  const isTabScope = projectWindowScope?.kind === 'tab'
  const hiddenProjects = isTabScope ? NO_HIDDEN_PROJECTS : indexHiddenProjects(repos, defaultHostId)
  const ownershipFilter = createPoppedOutOwnershipFilter(
    extras.hidePoppedOutWorkspaces === true && !projectWindowScope,
    extras.windowOwnership,
    extras.thisWindowKey
  )
  const {
    scopedWorktrees,
    scopedAncestorByIdentity,
    effectiveFilters = view.filters,
    forcedVisibleWorktreeIds
  } = scopeWorktreesForProjectWindow({
    scope: projectWindowScope,
    allWorktrees,
    ancestorByIdentity,
    repoOf: index.repoOf,
    defaultHostId,
    filters: view.filters,
    forcedVisibleWorktreeIds: extras.forcedVisibleWorktreeIds,
    lineageParentIdentities: index.lineageParentIdentities
  })
  const resolveWorktreeHostId = (worktree: Worktree): ExecutionHostId =>
    feedWorktreeHostId(index, worktree, defaultHostId) ?? defaultHostId
  const hostMatchingRepoOf = createHostMatchingRepoOf(repos, repoMap)

  const visibleWorktrees = selectVisibleSidebarWorktrees({
    rows: ownershipFilter.filterWorktrees(
      isTabScope
        ? scopedWorktrees
        : withoutBotListedWorktrees(scopedWorktrees, extras.botListedWorktreeIdentities),
      resolveWorktreeHostId
    ),
    ancestorByIdentity: ownershipFilter.filterAncestors(
      scopedAncestorByIdentity,
      resolveWorktreeHostId
    ),
    rankOf: (worktree) => rankByIdentity.get(getWorktreeHostIdentity(worktree)),
    filters: effectiveFilters,
    facts: {
      isArchived: (worktree) => worktree.isArchived,
      ...hiddenProjectRowFacts(hiddenProjects),
      isFolderWorkspace: () => false,
      repoId: (worktree) => worktree.repoId,
      hostId: (worktree) => feedWorktreeHostId(index, worktree, defaultHostId),
      isOtherClient: (worktree) =>
        isWorkspaceOwnedBySomeoneElse(worktree, pairedDeviceIdsByEnvironment),
      isDefaultBranch: (worktree) => factsOf(worktree)?.defaultBranch === true,
      isAutomationCreated: (worktree) => factsOf(worktree)?.automationCreated === true,
      isCliCreated: (worktree) => factsOf(worktree)?.cliCreated === true,
      isDetachedHead: (worktree) => factsOf(worktree)?.detachedHead === true,
      isMainWorktree: (worktree) => worktree.isMainWorktree,
      projectGroupId: (worktree) => {
        const repo = hostMatchingRepoOf(worktree)
        return repo ? (repo.projectGroupId ?? null) : undefined
      },
      isSleeping: (worktree) => {
        if (ownershipFilter.isWorktreeForeignOwned(worktree, resolveWorktreeHostId(worktree))) {
          return false
        }
        const identity = getWorktreeHostIdentity(worktree)
        const activity = domains.activity.get(identity)
        return !retained.has(identity) && (!activity || isIdleWorkspaceActivity(activity))
      }
    },
    worktreeLineageById: lineageById,
    lineageParentIdentities: index.lineageParentIdentities,
    isFolderProjectAnchor: hiddenProjects.isFolderProjectAnchor,
    filterRepoIds: effectiveFilters.filterRepoIds,
    preserveLineageParentOrder: view.sortBy === 'manual',
    forcedVisibleWorktreeIds
  })

  const visibleHostIdSet = getVisibleSidebarHostIdSet(
    view.visibleWorkspaceHostIds,
    view.workspaceHostScope
  )
  const filterProjectGroupIds = view.filters.filterProjectGroupIds ?? []
  let visibleRepos: readonly Repo[]
  let visibleFolderWorkspaces: readonly FolderWorkspace[]
  let visibleProjectGroups: readonly ProjectGroup[]
  if (projectWindowScope) {
    const folderScope = resolveFeedFolderScope({
      projectWindowScope,
      folderWorkspaces,
      projectGroups,
      botListedWorktreeIdentities: extras.botListedWorktreeIdentities,
      visibleHostIdSet,
      defaultHostId,
      hideWorkspacesFromOtherDevices: view.filters.hideWorkspacesFromOtherDevices,
      pairedDeviceIdsByEnvironment
    })
    visibleRepos = ownershipFilter.filterRepos(
      filterReposForProjectWindow(repos, projectWindowScope),
      defaultHostId
    )
    visibleFolderWorkspaces = ownershipFilter.filterFolders(folderScope.visibleFolderWorkspaces)
    visibleProjectGroups = folderScope.visibleProjectGroups
  } else {
    const catalogVisible = sidebarFeedVisibleCatalog({
      repos,
      projectGroups,
      folderWorkspaces,
      visibleWorkspaceHostIds: view.visibleWorkspaceHostIds,
      workspaceHostScope: view.workspaceHostScope,
      defaultHostId,
      hideWorkspacesFromOtherDevices: view.filters.hideWorkspacesFromOtherDevices,
      pairedDeviceIdsByEnvironment,
      botListedWorktreeIdentities: extras.botListedWorktreeIdentities,
      filterProjectGroupIds
    })
    visibleRepos = ownershipFilter.filterRepos(catalogVisible.repos, defaultHostId)
    visibleFolderWorkspaces = ownershipFilter.filterFolders(catalogVisible.folderWorkspaces)
    visibleProjectGroups = catalogVisible.projectGroups
  }
  const listed = new Set(workspaces.map((entry) => entry.worktree.id))
  const pendingCreations = filterFeedPendingCreationsForGroupFilter({
    creations: domains.creations,
    listedWorktreeIds: listed,
    projectWindowScope,
    filterProjectGroupIds,
    defaultHostId,
    repoMap,
    repoOf: hostMatchingRepoOf
  })
  const hostOptions = buildFeedHostOptions(domains, repos, view)
  const placeholderRepoIds = projectWindowScope
    ? new Set<string>()
    : getEmptyProjectPlaceholderRepoIds({
        groupBy,
        repos: visibleRepos,
        worktreesByRepo,
        visibleWorktrees,
        filterRepoIds: view.filters.filterRepoIds,
        hiddenProjects
      })
  const plan = planSidebarRows({
    groupBy,
    sortBy: view.sortBy,
    worktrees: visibleWorktrees,
    repoMap,
    repos,
    repoOfWorktree: index.repoOf,
    prGroupOf: (worktree) =>
      prGroupOfReviewFact(domains.review.get(getWorktreeHostIdentity(worktree))),
    // The catalog's order, not the feed's repoOrder: only it places a paired server's projects.
    repoOrder: getLogicalRepoOrderRankById(repos.map((repo) => repo.id)),
    workspaceStatuses: view.workspaceStatuses,
    projectOrderBy: view.projectOrderBy,
    lineageById,
    lineageParentIdentities: index.lineageParentIdentities,
    worktreeMap,
    nestLineage: true,
    projectGroups: visibleProjectGroups,
    placeholderRepoIds,
    importedWorktreesByRepo: filterRepoCandidateMapForProjectWindow(
      extras.importedWorktreesByRepo,
      projectWindowScope
    ),
    newExternalWorktreesInboxByRepo: filterRepoCandidateMapForProjectWindow(
      extras.newExternalWorktreesInboxByRepo,
      projectWindowScope
    ),
    pendingCreations,
    projectGrouping: catalog.projectGrouping,
    folderWorkspaces: visibleFolderWorkspaces,
    hostLabelById: new Map(hostOptions.map((host) => [host.id, host.label])),
    defaultHostId,
    pinnedDisplayPolicy: view.pinnedDisplayPolicy,
    filterRepoIds: effectiveFilters.filterRepoIds,
    hiddenProjects
  })
  return {
    visibleWorktrees,
    plan,
    worktreeMap,
    lineageById,
    placeholderRepoIds,
    visibleProjectGroups,
    visibleFolderWorkspaces,
    orderedHostOptions: orderHostSectionOptions(
      hostOptions,
      normalizeExecutionHostOrder(view.workspaceHostOrder ?? domains.desktop?.workspaceHostOrder)
    ),
    hostScoped: projectWindowScope
      ? false
      : view.workspaceHostScope !== ALL_EXECUTION_HOSTS_SCOPE ||
        view.visibleWorkspaceHostIds !== null,
    ...(projectWindowScope ? { projectWindowScope } : {})
  }
}
