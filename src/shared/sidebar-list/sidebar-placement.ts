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
  const renderableFolderWorkspaces = getRenderableFolderWorkspaces(
    inputs.folderWorkspaces,
    inputs.projectGroups
  )
  const folders = getSidebarFolderOccurrences(renderableFolderWorkspaces, inputs.hiddenProjects)
  const lineageChildren = inputs.nestLineage
    ? getSidebarLineageChildren(
        inputs.worktrees,
        inputs.lineageById,
        inputs.worktreeMap,
        inputs.filterRepoIds,
        inputs.lineageParentIdentities,
        folders.rows
      )
    : EMPTY_LINEAGE_CHILDREN
  return {
    folders,
    renderableFolderWorkspaces,
    lineageChildren,
    placedRows: folders.withPlacedRows(inputs.worktrees, lineageChildren)
  }
}
