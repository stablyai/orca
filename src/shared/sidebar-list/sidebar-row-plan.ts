import { groupedBy } from '../collections/grouped-by'
import { getFolderWorkspaceHostIdentity } from '../folder-workspaces/folder-workspace-worktree'
import type { FolderWorkspace } from '../folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../project/groups/project-group-types'
import type { Repo } from '../repository/repo-types'
import type { ProjectOrderBy } from '../ui-chrome/ui-chrome-types'
import type { WorktreeLineage } from '../worktree/lineage-types'
import type { SidebarLineageParentIdentities } from './lineage/worktree-lineage-projection'
import type { WorkspaceStatusDefinition, Worktree } from '../worktree/types'
import type { ExecutionHostId } from '../execution-host/execution-host'
import {
  NO_HIDDEN_PROJECTS,
  withoutHiddenFilterRepoIds,
  type HiddenProjects
} from '../project/catalog/hidden-projects'
import { ALL_GROUP_KEY, PINNED_GROUP_KEY } from './sections/group-keys'
import { appendOrderedGroups, type SectionAppendContext } from './sections/group-sections'

import {
  getLaneHostWorktreeScope,
  getMixedWorktreeHostContextLabels,
  getNoticeHostContextLabels
} from './hosts/host-labels'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo,
  type ProjectSectionModel
} from './sections/project-section-grouping'
import { createProjectGroupHostLookup } from './hosts/project-group-host-ids'
import { createSidebarRowHostLookup } from './hosts/sidebar-row-host'
import { buildWorktreeOccurrencePlan } from './lineage/worktree-occurrence-plan'
import { getWorktreeHostIdentity } from '../worktree/host-qualified-identity'
import type { OrderedGroupEntry } from './sections/worktree-group-entry'

import {
  appendProjectGroupSections,
  getProjectGroupOccurrencePaths
} from './sections/project-group-sections'
import { getSidebarLineageChildren } from './lineage/pinned-section-worktrees'
import { projectGroupIdsHiddenWhenEmpty } from './sections/empty-project-group-twins'
import { emitPinnedGroup } from './sections/pinned-group-rows'
import {
  appendWorktreeRows,
  buildPendingCreationRow,
  groupPendingCreationsByRepo
} from './sections/row-builders'
import { getRenderableFolderWorkspaces } from './folders/folder-workspace-lanes'
import {
  getNaturalFolderOccurrences,
  getSidebarFolderOccurrences,
  isFolderLaneSectionKey
} from './folders/folder-workspace-occurrences'
import type {
  ImportedWorktreesCardCandidate,
  NewExternalWorktreesInboxCandidate,
  PendingCreationRef,
  PinnedWorktreeDisplayPolicy,
  RepoOfWorktree,
  Row,
  SidebarPRGroupReader,
  WorktreeGroupBy
} from './row-types'
import { appendImportedWorktreeLines } from './sections/imported-worktree-lines'
import { createProjectIconRepoLookup } from './sections/project-icon-repo'
import { withRepoSectionDisplayLabels } from './sections/project-section-order'
import { buildSidebarOccurrenceSections } from './sections/sidebar-row-plan-sections'
import type { WorkspaceSortBy } from '../workspace-view/workspace-row-sort'

/** Everything the row builder reads. Pure data: no store, clock or client-specific state. */
export type SidebarRowPlanInputs = {
  activityMatches?: ReadonlySet<string>
  groupBy: WorktreeGroupBy
  sortBy: WorkspaceSortBy
  /** Visible worktrees in the frozen sort order. */
  worktrees: Worktree[]
  /** Host identities of the Done lane's rows, when it is ordered apart from `worktrees`. */
  doneLaneOrder?: readonly string[]
  repoMap: Map<string, Repo>
  /** Every host's registration of every project (repo.list); repoMap keeps one per id. */
  repos: readonly Repo[]
  /** Defaults to repoMap's registration for the row's repo id. */
  repoOfWorktree?: RepoOfWorktree
  prGroupOf: SidebarPRGroupReader
  repoOrder?: Map<string, number>
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  projectOrderBy: ProjectOrderBy
  lineageById: Record<string, WorktreeLineage>
  /** Parents resolved once over every visible store's complete rows; nesting reuses them. */
  lineageParentIdentities?: SidebarLineageParentIdentities
  worktreeMap: Map<string, Worktree>
  nestLineage: boolean
  projectGroups: readonly ProjectGroup[]
  placeholderRepos: ReadonlyMap<string, Repo>
  importedWorktreesByRepo: ReadonlyMap<string, ImportedWorktreesCardCandidate>
  newExternalWorktreesInboxByRepo: ReadonlyMap<string, NewExternalWorktreesInboxCandidate>
  pendingCreations: readonly PendingCreationRef[]
  projectGrouping?: ProjectSectionModel
  /** Visible folder workspaces in the frozen sort order. */
  folderWorkspaces: readonly FolderWorkspace[]
  hostLabelById?: ReadonlyMap<string, string>
  defaultHostId: ExecutionHostId
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
  filterRepoIds: readonly string[]
  /** A hidden project's rows reach the plan only under a folder workspace; they never make its section. */
  hiddenProjects?: HiddenProjects
  /** Filtered-out workspaces whose activity still ranks their project under Recent order. */
  activityOnlyWorktrees?: readonly Worktree[]
  /** The rows go under host sections, where every host lists its own groups. */
  hostScoped?: boolean
}

const EMPTY_LINEAGE_CHILDREN = new Map<string, Worktree[]>()

// Narrow the existing view before grouping or collapse. Pending creations and project-only
// notices have no agents of their own and must not leave otherwise empty projects visible.
function activityRows(inputs: SidebarRowPlanInputs): SidebarRowPlanInputs {
  const { activityMatches } = inputs
  if (!activityMatches) {
    return inputs
  }
  return {
    ...inputs,
    worktrees: inputs.worktrees.filter((row) => activityMatches.has(getWorktreeHostIdentity(row))),
    folderWorkspaces: inputs.folderWorkspaces.filter((folder) =>
      activityMatches.has(getFolderWorkspaceHostIdentity(folder))
    ),
    placeholderRepos: new Map(),
    pendingCreations: [],
    importedWorktreesByRepo: new Map(),
    newExternalWorktreesInboxByRepo: new Map()
  }
}

/** Plans the sidebar's sections once; `render` emits rows for a collapse state. */
export function planSidebarRows(inputs: SidebarRowPlanInputs) {
  const {
    groupBy,
    sortBy,
    worktrees,
    repoMap,
    repos,
    repoOfWorktree,
    prGroupOf,
    repoOrder,
    workspaceStatuses,
    projectOrderBy,
    worktreeMap,
    projectGroups,
    placeholderRepos,
    importedWorktreesByRepo,
    newExternalWorktreesInboxByRepo,
    pendingCreations,
    projectGrouping,
    folderWorkspaces,
    hostLabelById,
    defaultHostId,
    pinnedDisplayPolicy
  } = activityRows(inputs)
  const filterRepoIds = withoutHiddenFilterRepoIds(
    inputs.filterRepoIds,
    inputs.hiddenProjects ?? NO_HIDDEN_PROJECTS
  )
  const hideEmptyGroups =
    groupBy === 'repo' &&
    projectGroups.length > 0 &&
    (filterRepoIds.length > 0 || !!inputs.activityMatches)
  const projectIndex = buildProjectGroupingIndex(projectGrouping)
  const repoOf = repoOfWorktree ?? ((worktree: Worktree) => repoMap.get(worktree.repoId))
  // Resolve folder membership before groupBy; every mode renders the same set (#15362).
  const renderableFolderWorkspaces = getRenderableFolderWorkspaces(folderWorkspaces, projectGroups)
  const pendingByRepo = groupPendingCreationsByRepo(pendingCreations)

  const projectGroupPaths = getProjectGroupOccurrencePaths(projectGroups)
  // Folder rows are occurrences too, so a folder parent nests its children like any other row.
  const folders = getSidebarFolderOccurrences(renderableFolderWorkspaces, inputs.hiddenProjects)
  const lineageChildren = inputs.nestLineage
    ? getSidebarLineageChildren(
        worktrees,
        inputs.lineageById,
        worktreeMap,
        filterRepoIds,
        inputs.lineageParentIdentities,
        folders.rows
      )
    : EMPTY_LINEAGE_CHILDREN
  let naturalFolders = folders
  const occurrencePlan = buildWorktreeOccurrencePlan({
    rows: folders.withPlacedRows(worktrees, lineageChildren),
    identityOf: getWorktreeHostIdentity,
    childrenByParentIdentity: lineageChildren,
    isPinned: (worktree) => worktree.isPinned === true,
    duplicatePinned: pinnedDisplayPolicy === 'duplicate-in-groups',
    owningSectionKeyOf: (worktree) =>
      getProjectGroupingForRepo(worktree.repoId, repoMap, projectIndex).key,
    projectIdOf: (worktree) => worktree.repoId,
    sectionsOf: ({ pinned, natural, displayRootByIdentity }) => {
      if (pinnedDisplayPolicy === 'single-location') {
        naturalFolders = getNaturalFolderOccurrences(folders, pinned, inputs.hiddenProjects)
      }
      return buildSidebarOccurrenceSections({
        groupBy,
        sortBy,
        doneLaneOrder: inputs.doneLaneOrder,
        pinned,
        natural,
        displayRootByIdentity,
        folders: naturalFolders,
        lineageChildren,
        repoMap,
        prGroupOf,
        workspaceStatuses,
        projectIndex,
        placeholderRepos,
        importedWorktreesByRepo,
        newExternalWorktreesInboxByRepo,
        pendingByRepo,
        repoOrder,
        projectOrderBy,
        renderableFolderWorkspaces: naturalFolders.renderable,
        projectGroupPaths,
        activityOnlyWorktrees: inputs.activityOnlyWorktrees
      })
    }
  })
  const pinnedSectionWorktrees =
    occurrencePlan.sections.find((section) => section.key === PINNED_GROUP_KEY)?.group.items ?? []
  const orderedGroups: OrderedGroupEntry[] = []
  for (let i = 0; i < occurrencePlan.sections.length; i += 1) {
    const section = occurrencePlan.sections[i]
    if (section.key !== PINNED_GROUP_KEY && !isFolderLaneSectionKey(section.key)) {
      orderedGroups.push([section.key, section.group])
    }
  }
  const hiddenGroupIds = projectGroupIdsHiddenWhenEmpty(inputs, orderedGroups, projectIndex)
  const render = (collapsedGroups: Set<string>): Row[] => {
    const result: Row[] =
      groupBy === 'repo'
        ? []
        : pendingCreations.map((creation) => buildPendingCreationRow(creation, repoMap))
    // Include pinned-only rows when testing mixed hosts or pinned remotes lose host labels.
    const mixedWorktreeHostContextLabels = getMixedWorktreeHostContextLabels(
      worktrees,
      renderableFolderWorkspaces,
      repoOf,
      hostLabelById,
      defaultHostId
    )
    // Project ambiguity is independent of section/host filters; repoMap decides it, candidate maps gate notice eligibility.
    const importedById = groupedBy([...importedWorktreesByRepo.values()], ({ repo }) => repo.id)
    const inboxById = groupedBy(
      [...newExternalWorktreesInboxByRepo.values()],
      ({ repo }) => repo.id
    )
    let noticeHostContextLabelByRepoId: ReturnType<typeof getNoticeHostContextLabels>
    if (importedWorktreesByRepo.size > 0 || newExternalWorktreesInboxByRepo.size > 0) {
      const noticeRepoIds = new Set([...importedById.keys(), ...inboxById.keys()])
      noticeHostContextLabelByRepoId = getNoticeHostContextLabels(
        noticeRepoIds,
        repoMap.keys(),
        repoMap,
        projectIndex,
        hostLabelById
      )
    }
    emitPinnedGroup(
      pinnedSectionWorktrees,
      repoOf,
      defaultHostId,
      collapsedGroups,
      result,
      occurrencePlan,
      folders.pairByIdentity,
      mixedWorktreeHostContextLabels
    )
    const withImportedLines = (rows: Row[]): Row[] =>
      appendImportedWorktreeLines(rows, { importedWorktreesByRepo, defaultHostId, hostLabelById })
    if (groupBy === 'none') {
      const naturalWorktrees =
        orderedGroups.length === 1
          ? orderedGroups[0][1].items
          : orderedGroups.flatMap(([, group]) => group.items)
      // Folder-only accounts must still render flat rows (#15362).
      if (naturalWorktrees.length > 0 || naturalFolders.renderable.length > 0) {
        const { hostWorktreeCounts, hostWorktreeIds } = getLaneHostWorktreeScope(
          naturalWorktrees,
          naturalFolders.renderable,
          repoOf,
          defaultHostId
        )
        result.push({
          type: 'header',
          key: ALL_GROUP_KEY,
          count: naturalWorktrees.length + naturalFolders.renderable.length,
          icon: { kind: 'all' },
          hostWorktreeCounts,
          hostWorktreeIds,
          worktreeIds: naturalWorktrees.map((worktree) => worktree.id)
        })
        if (!collapsedGroups.has(ALL_GROUP_KEY)) {
          appendWorktreeRows(result, repoOf, occurrencePlan, {
            collapsedGroups,
            groupDepth: 0,
            sectionKey: ALL_GROUP_KEY,
            hostContextLabelByWorktreeIdentity: mixedWorktreeHostContextLabels,
            folderPairByIdentity: folders.pairByIdentity
          })
        }
      }
      return withImportedLines(result)
    }

    const sectionContext: SectionAppendContext = {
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
      noticeHostContextLabelByRepoId,
      occurrencePlan,
      folderPairByIdentity: folders.pairByIdentity
    }

    if (groupBy !== 'repo' || projectGroups.length === 0) {
      appendOrderedGroups(
        sectionContext,
        groupBy === 'repo' ? withRepoSectionDisplayLabels(orderedGroups) : orderedGroups
      )
      return groupBy === 'repo' ? result : withImportedLines(result)
    }

    appendProjectGroupSections(sectionContext, {
      orderedGroups,
      projectGroups,
      folderWorkspaces: naturalFolders.renderable,
      hideEmptyGroups,
      hiddenGroupIds,
      projectOrderBy,
      repoOrder
    })

    return result
  }
  // Only host sections read it, to place an empty group; built once per plan, on first use.
  const getProjectGroupHostIds = createProjectGroupHostLookup(repos, projectGroups, defaultHostId)
  const getProjectIconRepo = createProjectIconRepoLookup(repos, repoMap, projectIndex)
  const hostIdOf = createSidebarRowHostLookup(folders.pairByIdentity, repoOf, defaultHostId)
  return {
    occurrencePlan: { ...occurrencePlan, hostIdOf },
    render,
    getProjectGroupHostIds,
    getProjectIconRepo
  }
}
