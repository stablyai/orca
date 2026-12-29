import {
  ALL_EXECUTION_HOSTS_SCOPE,
  normalizeExecutionHostOrder,
  type ExecutionHostId,
  type ExecutionHostScope
} from '../../execution-host/execution-host'
import type { ProjectGroup } from '../../project/groups/project-group-types'
import { getLogicalRepoOrderRankById } from '../sections/project-section-order'
import type { SidebarFeedCatalog } from '../catalog/sidebar-feed-catalog'
import type { ProjectOrderBy } from '../../ui-chrome/ui-chrome-types'
import { isWorkspaceOwnedBySomeoneElse } from '../../workspace-view/workspace-creator-visibility'
import {
  sweepsSleepingMainWorktrees,
  type WorkspaceRowFilters
} from '../../workspace-view/workspace-row-filters'
import type { WorkspaceSortBy as SortBy } from '../../workspace-view/workspace-row-sort'
import { withoutRelayedWslCopies } from '../../remote-runtime/relay/relayed-wsl-listed-copies'
import { getFolderWorkspaceHostIdentity } from '../../folder-workspaces/folder-workspace-worktree'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import {
  hiddenProjectRowFacts,
  indexHiddenProjects,
  NO_HIDDEN_PROJECTS
} from '../../project/catalog/hidden-projects'
import {
  buildFeedHostOptions,
  feedPairedDeviceIdsByEnvironment,
  feedWorktreeHostId,
  type SidebarFeedIndex
} from './sidebar-feed-index'
import type { WorkspaceStatusDefinition, Worktree } from '../../worktree/types'
import type { WorktreeLineage } from '../../worktree/lineage-types'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo
} from '../sections/project-section-grouping'
import {
  getEmptyProjectPlaceholderRepoIds,
  preferConfirmedPlaceholders,
  resolvePlaceholderOwners
} from '../catalog/empty-project-placeholder-repos'
import { filterReposForVisibleHosts, getVisibleSidebarHostIdSet } from '../hosts/host-filtering'
import { orderHostSectionOptions } from '../hosts/host-section-order'
import type { HostSectionOption } from '../hosts/host-section-rows'
import type { PinnedWorktreeDisplayPolicy, WorktreeGroupBy } from '../row-types'
import type { SidebarFeedWindowExtras } from '../sidebar-feed-extras'
import { getHiddenMainCheckouts } from '../selection/hidden-main-checkouts'
import { isDefaultBranchWorkspace } from '../../worktree/visibility/workspace-kinds'
import { feedPendingCreations } from './feed-pending-creations'
import { groupedBy } from '../../collections/grouped-by'
import { indexFeedWorktrees } from './feed-worktree-lookups'
import type { SidebarFeedDomains } from './sidebar-feed-domains'
import { planSidebarRows } from '../sidebar-row-plan'
import { orderFolderWorkspaces } from '../folders/folder-workspace-order'
import {
  selectVisibleSidebarWorktrees,
  withoutBotListedWorktrees
} from '../selection/visible-worktrees'
import { isIdleWorkspaceActivity } from '../feed-facts/workspace-activity-facts'
import { prGroupOfReviewFact } from '../feed-facts/workspace-review-facts'
import { resolveFeedFolderScope, shouldSkipBotHiddenFilter } from '../project-window-folder-scope'
import {
  filterRepoCandidateMapForProjectWindow,
  filterReposForProjectWindow,
  scopeWorktreesForProjectWindow,
  type ProjectWindowScope
} from '../project-window-scope'
import {
  createPoppedOutOwnershipFilter,
  withoutPoppedOutProjectGroups
} from '../windows/popped-out-workspace-filter'

/** The host's view settings a reader shows the list with; the host's own phone reads them off ui.get. */
export type SidebarFeedView = {
  groupBy: WorktreeGroupBy
  sortBy: SortBy
  projectOrderBy: ProjectOrderBy
  collapsedGroups: ReadonlySet<string>
  filters: WorkspaceRowFilters
  workspaceHostScope: ExecutionHostScope
  visibleWorkspaceHostIds: readonly ExecutionHostId[] | null
  /** Searches can reveal an empty project without widening the selected computers. */
  scopeEmptyProjectsToVisibleHosts?: boolean
  /** Search can match a grouped empty copy on a different host than the workspace. */
  groupedPlaceholderRepos?: ReadonlyMap<string, SidebarFeedCatalog['repos'][number]>
  /** Mobile may retain stale hide markers until the next successful repo list. */
  fallbackPlaceholderIds?: ReadonlySet<string>
  /** Matching fallbacks whose confirmed header was removed by search. */
  preferredPlaceholderIds?: ReadonlySet<string>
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

export type SidebarFeedPlan = {
  visibleWorktrees: Worktree[]
  plan: ReturnType<typeof planSidebarRows>
  worktreeMap: Map<string, Worktree>
  lineageById: Record<string, WorktreeLineage>
  placeholderRepoIds: Set<string>
  visibleProjectGroups: readonly ProjectGroup[]
  visibleFolderWorkspaces: readonly FolderWorkspace[]
  workspaceHostOrder: readonly ExecutionHostId[]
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
  const { workspaces, worktrees: allWorktrees, folderWorkspaces } = index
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
  const skipBotHiddenFilter = shouldSkipBotHiddenFilter(projectWindowScope)
  // A scoped window shows one route's rows, so there is no direct copy to list instead.
  const relayedWslCopies = projectWindowScope ? undefined : extras.relayedWslCopies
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

  const botListed = skipBotHiddenFilter ? undefined : extras.botListedWorktreeIdentities
  const projectWorktrees = withoutBotListedWorktrees(scopedWorktrees, botListed)
  const everyVisibleWorktree = selectVisibleSidebarWorktrees({
    rows: ownershipFilter.filterWorktrees(projectWorktrees, resolveWorktreeHostId),
    ancestorByIdentity: ownershipFilter.filterAncestors(
      scopedAncestorByIdentity,
      resolveWorktreeHostId
    ),
    botListedWorktreeIdentities: botListed,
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
  const visibleWorktrees = withoutRelayedWslCopies(
    everyVisibleWorktree,
    getWorktreeHostIdentity,
    relayedWslCopies
  )

  const visibleHostIdSet = getVisibleSidebarHostIdSet(
    view.visibleWorkspaceHostIds,
    view.workspaceHostScope
  )
  const pendingCreations = feedPendingCreations(domains, index, projectWindowScope)
  const scopedRepos = projectWindowScope
    ? filterReposForProjectWindow(repos, projectWindowScope)
    : filterReposForVisibleHosts(repos, visibleHostIdSet, defaultHostId)
  const visibleRepos = ownershipFilter.filterRepos(
    scopedRepos,
    () => ({
      worktrees: projectWorktrees,
      worktreeHostIdOf: resolveWorktreeHostId,
      creations: pendingCreations
    }),
    defaultHostId
  )
  const folderScope = resolveFeedFolderScope({
    projectWindowScope,
    folderWorkspaces,
    projectGroups,
    scopedRepos: visibleRepos,
    botListedWorktreeIdentities: extras.botListedWorktreeIdentities,
    visibleHostIdSet,
    defaultHostId,
    hideWorkspacesFromOtherDevices: view.filters.hideWorkspacesFromOtherDevices,
    pairedDeviceIdsByEnvironment
  })
  const foldersHere = ownershipFilter.filterFolders(folderScope.visibleFolderWorkspaces)
  const visibleFolderWorkspaces = orderFolderWorkspaces(
    withoutRelayedWslCopies(foldersHere, getFolderWorkspaceHostIdentity, relayedWslCopies),
    rankedIdentities
  )
  const visibleProjectGroups = withoutPoppedOutProjectGroups(
    folderScope.visibleProjectGroups,
    { repos: scopedRepos, folderWorkspaces: folderScope.visibleFolderWorkspaces },
    // Relayed copies still count here: no window took them.
    { repos: visibleRepos, folderWorkspaces: foldersHere }
  )
  const hostOptions = buildFeedHostOptions(domains, repos, view)
  const placeholderRepoIds = projectWindowScope
    ? new Set<string>()
    : getEmptyProjectPlaceholderRepoIds({
        groupBy,
        repos: visibleRepos,
        // An excluded host's copy must not make a project look occupied on this phone.
        worktreesByRepo:
          view.scopeEmptyProjectsToVisibleHosts && visibleHostIdSet && groupBy === 'repo'
            ? Object.fromEntries(
                groupedBy(
                  allWorktrees.filter((row) => visibleHostIdSet.has(resolveWorktreeHostId(row))),
                  (row) => row.repoId
                )
              )
            : worktreesByRepo,
        visibleWorktrees,
        filterRepoIds: view.filters.filterRepoIds,
        sweepsSleepingMainWorktrees: sweepsSleepingMainWorktrees(view.filters),
        hiddenProjects
      })
  const { repoMap, projectGrouping } = resolvePlaceholderOwners(
    index.repoMap,
    catalog.projectGrouping,
    placeholderRepoIds,
    view.groupedPlaceholderRepos
  )
  const fallbackIds = view.fallbackPlaceholderIds
  if (fallbackIds?.size && placeholderRepoIds.size > 1) {
    const projects = buildProjectGroupingIndex(projectGrouping)
    const keyOf = (id: string) => getProjectGroupingForRepo(id, repoMap, projects).key
    const preferred = view.preferredPlaceholderIds
    if (preferred) {
      preferConfirmedPlaceholders(placeholderRepoIds, (id) => !preferred.has(id), keyOf)
    }
    preferConfirmedPlaceholders(placeholderRepoIds, (id) => fallbackIds.has(id), keyOf)
  }
  const hostScoped = projectWindowScope
    ? false
    : view.workspaceHostScope !== ALL_EXECUTION_HOSTS_SCOPE || view.visibleWorkspaceHostIds !== null
  const plan = planSidebarRows({
    groupBy,
    sortBy: view.sortBy,
    worktrees: visibleWorktrees,
    doneLaneOrder: extras.doneLaneOrder,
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
    projectGrouping,
    folderWorkspaces: visibleFolderWorkspaces,
    hostLabelById: new Map(hostOptions.map((host) => [host.id, host.label])),
    defaultHostId,
    pinnedDisplayPolicy: view.pinnedDisplayPolicy,
    filterRepoIds: effectiveFilters.filterRepoIds,
    hiddenProjects,
    activityOnlyWorktrees:
      groupBy === 'repo' && view.projectOrderBy === 'recent'
        ? getHiddenMainCheckouts({
            repos: visibleRepos,
            worktreesByRepo,
            visibleWorktrees,
            repoOf: index.repoOf,
            defaultHostId,
            hiddenDevices: effectiveFilters.hideWorkspacesFromOtherDevices
              ? pairedDeviceIdsByEnvironment
              : undefined,
            botListed,
            // Feed rows drop HEAD and the VM checkout mode, so the host's own fact decides; older hosts omit it.
            isDefaultBranch: (worktree, repo) =>
              factsOf(worktree)?.defaultBranch ?? isDefaultBranchWorkspace(worktree, repo)
          })
        : undefined,
    hostScoped
  })
  const workspaceHostOrder = normalizeExecutionHostOrder(
    view.workspaceHostOrder ?? domains.desktop?.workspaceHostOrder
  )
  return {
    visibleWorktrees,
    plan,
    worktreeMap,
    lineageById,
    placeholderRepoIds,
    visibleProjectGroups,
    visibleFolderWorkspaces,
    workspaceHostOrder,
    orderedHostOptions: orderHostSectionOptions(hostOptions, workspaceHostOrder),
    hostScoped,
    ...(projectWindowScope ? { projectWindowScope } : {})
  }
}
