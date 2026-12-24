import {
  ALL_EXECUTION_HOSTS_SCOPE,
  normalizeExecutionHostOrder,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import { getLogicalRepoOrderRankById } from '../sections/project-section-order'
import { isWorkspaceOwnedBySomeoneElse } from '../../workspace-view/workspace-creator-visibility'
import { withoutRelayedWslCopies } from '../../remote-runtime/relay/relayed-wsl-listed-copies'
import { getFolderWorkspaceHostIdentity } from '../../folder-workspaces/folder-workspace-worktree'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import {
  hiddenProjectRowFacts,
  indexHiddenProjects,
  NO_HIDDEN_PROJECTS
} from '../../project/catalog/hidden-projects'
import {
  buildFeedHostOptionSets,
  feedPairedDeviceIdsByEnvironment,
  feedWorktreeHostId,
  type SidebarFeedIndex
} from './sidebar-feed-index'
import type { Worktree } from '../../worktree/types'
import type { WorktreeLineage } from '../../worktree/lineage-types'
import { getEmptyProjectPlaceholderRepoIds } from '../catalog/empty-project-placeholder-repos'
import { filterReposForVisibleHosts, getVisibleSidebarHostIdSet } from '../hosts/host-filtering'
import { orderHostSectionOptions } from '../hosts/host-section-order'
import type { SidebarFeedWindowExtras } from '../sidebar-feed-extras'
import { feedPendingCreations } from './feed-pending-creations'
import { indexFeedWorktrees } from './feed-worktree-lookups'
import type { SidebarFeedDomains } from './sidebar-feed-domains'
import { planSidebarRows } from '../sidebar-row-plan'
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
  scopeWorktreesForProjectWindow
} from '../project-window-scope'
import {
  createPoppedOutOwnershipFilter,
  withoutPoppedOutProjectGroups
} from '../windows/popped-out-workspace-filter'
import type {
  SidebarFeedCatalog,
  SidebarFeedPlan,
  SidebarFeedView
} from './sidebar-feed-plan-types'

export type {
  SidebarFeedCatalog,
  SidebarFeedPlan,
  SidebarFeedRows,
  SidebarFeedView
} from './sidebar-feed-plan-types'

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

  const projectWorktrees = skipBotHiddenFilter
    ? scopedWorktrees
    : withoutBotListedWorktrees(scopedWorktrees, extras.botListedWorktreeIdentities)
  const everyVisibleWorktree = selectVisibleSidebarWorktrees({
    rows: ownershipFilter.filterWorktrees(projectWorktrees, resolveWorktreeHostId),
    ancestorByIdentity: ownershipFilter.filterAncestors(
      scopedAncestorByIdentity,
      resolveWorktreeHostId
    ),
    botListedWorktreeIdentities: skipBotHiddenFilter
      ? undefined
      : extras.botListedWorktreeIdentities,
    rankOf: (worktree) => rankByIdentity.get(getWorktreeHostIdentity(worktree)),
    filters: effectiveFilters,
    facts: {
      isArchived: (worktree) => worktree.isArchived,
      ...hiddenProjectRowFacts(hiddenProjects),
      hiddenHostIds: view.hiddenHostIds,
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
  const pendingCreations = feedPendingCreations(
    domains,
    index,
    projectWindowScope,
    view.hiddenHostIds,
    defaultHostId
  )
  const scopedRepos = filterReposForVisibleHosts(
    projectWindowScope ? filterReposForProjectWindow(repos, projectWindowScope) : repos,
    projectWindowScope ? null : visibleHostIdSet,
    defaultHostId,
    view.hiddenHostIds
  )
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
    hiddenHostIds: view.hiddenHostIds,
    defaultHostId,
    hideWorkspacesFromOtherDevices: view.filters.hideWorkspacesFromOtherDevices,
    pairedDeviceIdsByEnvironment
  })
  const foldersHere = ownershipFilter.filterFolders(folderScope.visibleFolderWorkspaces)
  const visibleFolderWorkspaces = withoutRelayedWslCopies(
    foldersHere,
    getFolderWorkspaceHostIdentity,
    relayedWslCopies
  )
  const visibleProjectGroups = withoutPoppedOutProjectGroups(
    folderScope.visibleProjectGroups,
    { repos: scopedRepos, folderWorkspaces: folderScope.visibleFolderWorkspaces },
    // Relayed copies still count here: no window took them.
    { repos: visibleRepos, folderWorkspaces: foldersHere }
  )
  const { visible: hostOptions, allIds: allHostOptionIds } = buildFeedHostOptionSets(
    domains,
    repos,
    view
  )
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
  const hostOrder = normalizeExecutionHostOrder(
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
    orderedHostOptions: orderHostSectionOptions(hostOptions, hostOrder),
    allHostOptionIds,
    hostScoped:
      !projectWindowScope &&
      (view.workspaceHostScope !== ALL_EXECUTION_HOSTS_SCOPE ||
        view.visibleWorkspaceHostIds !== null),
    ...(projectWindowScope ? { projectWindowScope } : {})
  }
}
