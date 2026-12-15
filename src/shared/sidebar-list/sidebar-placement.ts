import { NO_HIDDEN_PROJECTS, withoutHiddenFilterRepoIds } from '../project/catalog/hidden-projects'
import type { Worktree } from '../worktree/types'
import type { SidebarRowPlanInputs } from './sidebar-row-plan'
import { getSidebarLineageChildren } from './lineage/pinned-section-worktrees'
import { getSidebarFolderOccurrences } from './folders/folder-workspace-occurrences'
import { getRenderableFolderWorkspaces } from './folders/folder-workspace-lanes'

const EMPTY_LINEAGE_CHILDREN = new Map<string, Worktree[]>()

export function getSidebarPlacement(
  inputs: Pick<
    SidebarRowPlanInputs,
    | 'projectGroups'
    | 'folderWorkspaces'
    | 'hiddenProjects'
    | 'nestLineage'
    | 'lineageById'
    | 'worktreeMap'
    | 'filterRepoIds'
    | 'lineageParentIdentities'
  > & { worktrees: readonly Worktree[] }
) {
  const hiddenProjects = inputs.hiddenProjects ?? NO_HIDDEN_PROJECTS
  const filterRepoIds = withoutHiddenFilterRepoIds(inputs.filterRepoIds, hiddenProjects)
  const renderableFolderWorkspaces = getRenderableFolderWorkspaces(
    inputs.folderWorkspaces,
    inputs.projectGroups
  )
  const folders = getSidebarFolderOccurrences(renderableFolderWorkspaces, hiddenProjects)
  const lineageChildren = inputs.nestLineage
    ? getSidebarLineageChildren(
        inputs.worktrees,
        inputs.lineageById,
        inputs.worktreeMap,
        filterRepoIds,
        inputs.lineageParentIdentities,
        folders.rows
      )
    : EMPTY_LINEAGE_CHILDREN
  return {
    filterRepoIds,
    folders,
    renderableFolderWorkspaces,
    lineageChildren,
    placedRows: folders.withPlacedRows(inputs.worktrees, lineageChildren)
  }
}
