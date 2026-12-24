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
  fullyHiddenProjectGroupIds,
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
import { indexHostProjectGroups } from './hosts/host-project-groups'
import { createProjectGroupHostLookup } from './hosts/project-group-host-ids'
import { buildWorktreeOccurrencePlan } from './lineage/worktree-occurrence-plan'
import { getWorktreeHostIdentity } from '../worktree/host-qualified-identity'

import { appendProjectGroupSections } from './sections/project-group-sections'
import { getSidebarLineageChildren } from './lineage/pinned-section-worktrees'
import { emitPinnedGroup } from './sections/pinned-group-rows'
import {
  appendWorktreeRows,
  buildPendingCreationRow,
  groupPendingCreationsByRepo
} from './sections/row-builders'
import { getRenderableFolderWorkspaces } from './folders/folder-workspace-lanes'
import {
  getFolderLaneSectionKey,
  getNaturalFolderOccurrences,
  getSidebarFolderOccurrences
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
import { withRepoSectionDisplayLabels } from './sections/project-section-order'
import {
  buildSidebarOccurrenceSections,
  orderedProjectEntries
} from './sections/sidebar-row-plan-sections'
import type { WorkspaceSortBy } from '../workspace-view/workspace-row-sort'

/** Everything the row builder reads. Pure data: no store, clock or client-specific state. */
export type SidebarRowPlanInputs = {
  groupBy: WorktreeGroupBy
  sortBy: WorkspaceSortBy
  /** Visible worktrees in the frozen sort order. */
  worktrees: Worktree[]
  repoMap: Map<string, Repo>
  /** Every host's registration of every project (repo.list); repoMap keeps one per id. */
  repos: readonly Repo[]
  /** Defaults to repoMap's registration for the row's repo id. */
  repoOfWorktree?: RepoOfWorktree
  /** All group registrations before an explicit host filter hides any of them. */
  hostGroupCatalog?: readonly ProjectGroup[]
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
  placeholderRepoIds: ReadonlySet<string>
  importedWorktreesByRepo: ReadonlyMap<string, ImportedWorktreesCardCandidate>
  newExternalWorktreesInboxByRepo: ReadonlyMap<string, NewExternalWorktreesInboxCandidate>
  pendingCreations: readonly PendingCreationRef[]
  projectGrouping?: ProjectSectionModel
  folderWorkspaces: readonly FolderWorkspace[]
  hostLabelById?: ReadonlyMap<string, string>
  defaultHostId: ExecutionHostId
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
  filterRepoIds: readonly string[]
  /** A hidden project's rows reach the plan only under a folder workspace; they never make its section. */
  hiddenProjects?: HiddenProjects
}

const EMPTY_LINEAGE_CHILDREN = new Map<string, Worktree[]>()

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
    lineageById,
    lineageParentIdentities,
    worktreeMap,
    nestLineage,
    projectGroups,
    placeholderRepoIds,
    importedWorktreesByRepo,
    newExternalWorktreesInboxByRepo,
    pendingCreations,
    projectGrouping,
    folderWorkspaces,
    hostLabelById,
    defaultHostId,
    pinnedDisplayPolicy
  } = inputs
  const filterRepoIds = withoutHiddenFilterRepoIds(
    inputs.filterRepoIds,
    inputs.hiddenProjects ?? NO_HIDDEN_PROJECTS
  )
  const hideEmptyGroups = groupBy === 'repo' && projectGroups.length > 0 && filterRepoIds.length > 0
  const hiddenGroupIds = fullyHiddenProjectGroupIds(projectGroups, repos)
  const projectIndex = buildProjectGroupingIndex(projectGrouping)
  const repoOf = repoOfWorktree ?? ((worktree: Worktree) => repoMap.get(worktree.repoId))
  // Resolve folder membership before groupBy; every mode renders the same set (#15362).
  const groupIndex = indexHostProjectGroups(inputs)
  const renderableFolderWorkspaces = getRenderableFolderWorkspaces(
    folderWorkspaces,
    projectGroups,
    groupIndex
  )
  const pendingByRepo = groupPendingCreationsByRepo(pendingCreations)

  // Folder rows are occurrences too, so a folder parent nests its children like any other row.
  const folders = getSidebarFolderOccurrences(renderableFolderWorkspaces, inputs.hiddenProjects)
  const lineageChildren = nestLineage
    ? getSidebarLineageChildren(
        worktrees,
        lineageById,
        worktreeMap,
        filterRepoIds,
        lineageParentIdentities,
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
        pinned,
        natural,
        displayRootByIdentity,
        folders: naturalFolders,
        lineageChildren,
        repoMap,
        prGroupOf,
        workspaceStatuses,
        projectIndex,
        placeholderRepoIds,
        importedWorktreesByRepo,
        newExternalWorktreesInboxByRepo,
        pendingByRepo,
        repoOrder,
        projectOrderBy,
        renderableFolderWorkspaces: naturalFolders.renderable,
        groupIndex,
        hosts:
          inputs.hostGroupCatalog && projectGroups.length ? { repoOf, defaultHostId } : undefined
      })
    }
  })
  const pinnedSectionWorktrees =
    occurrencePlan.sections.find((section) => section.key === PINNED_GROUP_KEY)?.group.items ?? []
  const orderedGroups = orderedProjectEntries(occurrencePlan.sections)
  const render = (collapsedGroups: Set<string>): Row[] => {
    const result: Row[] = []
    if (groupBy !== 'repo') {
      for (const creation of pendingCreations) {
        result.push(buildPendingCreationRow(creation, repoMap))
      }
    }
    // Include pinned-only rows when testing mixed hosts or pinned remotes lose host labels.
    const mixedWorktreeHostContextLabels = getMixedWorktreeHostContextLabels(
      worktrees,
      renderableFolderWorkspaces,
      repoOf,
      hostLabelById,
      defaultHostId
    )
    // Project ambiguity is independent of section/host filters; repoMap decides it, candidate maps gate notice eligibility.
    let noticeHostContextLabelByRepoId: ReturnType<typeof getNoticeHostContextLabels>
    if (importedWorktreesByRepo.size > 0 || newExternalWorktreesInboxByRepo.size > 0) {
      const noticeRepoIds = new Set(importedWorktreesByRepo.keys())
      for (const repoId of newExternalWorktreesInboxByRepo.keys()) {
        noticeRepoIds.add(repoId)
      }
      noticeHostContextLabelByRepoId = getNoticeHostContextLabels(
        noticeRepoIds,
        repoMap.keys(),
        repoMap,
        projectIndex,
        hostLabelById
      )
    }
    const appendRootRows = (sectionKey: string): void =>
      appendWorktreeRows(result, repoOf, occurrencePlan, {
        collapsedGroups,
        groupDepth: 0,
        sectionKey,
        hostContextLabelByWorktreeIdentity: mixedWorktreeHostContextLabels,
        folderPairByIdentity: folders.pairByIdentity
      })
    if (groupBy === 'repo' && naturalFolders.renderable.length > 0) {
      appendRootRows(getFolderLaneSectionKey(null))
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
          appendRootRows(ALL_GROUP_KEY)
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
      importedWorktreesByRepo,
      newExternalWorktreesInboxByRepo,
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
      groupIndex,
      folderWorkspaces: naturalFolders.renderable,
      hideEmptyGroups,
      hiddenGroupIds,
      projectOrderBy,
      repoOrder
    })

    return result
  }
  // Only host sections read it, to place an empty group; built once per plan, on first use.
  const getProjectGroupHostIds = createProjectGroupHostLookup(repos, groupIndex, defaultHostId)
  return { occurrencePlan, render, getProjectGroupHostIds }
}
