import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { Repo } from '../../repository/repo-types'
import type { PendingCreationRef } from '../row-types'
import type { ProjectWindowScope } from '../project-window-scope'
import { filterPendingCreationRefsForGroupFilter } from '../../workspace-view/project-group-filter'
import { projectGroupIdOfPendingCreation, type SidebarFeedIndex } from './sidebar-feed-index'
import type { WorkspaceCreation } from '../feed-facts/workspace-creations'

/** Feed pending creations that still pass the active group selection. */
export function filterFeedPendingCreationsForGroupFilter(args: {
  creations: ReadonlyMap<string, WorkspaceCreation>
  listedWorktreeIds: ReadonlySet<string>
  projectWindowScope?: ProjectWindowScope
  filterProjectGroupIds: readonly string[]
  defaultHostId: ExecutionHostId
  repoMap: ReadonlyMap<string, Repo>
  repoOf: SidebarFeedIndex['repoOf']
}): readonly PendingCreationRef[] {
  if (args.projectWindowScope?.kind === 'pending') {
    return []
  }
  const projectRepoId =
    args.projectWindowScope?.kind === 'project' ? args.projectWindowScope.repoId : null
  return filterPendingCreationRefsForGroupFilter(
    [...args.creations].flatMap(([creationId, creation]) =>
      (creation.worktreeId !== undefined && args.listedWorktreeIds.has(creation.worktreeId)) ||
      (projectRepoId !== null && creation.repoId !== projectRepoId)
        ? []
        : [
            {
              creationId,
              repoId: creation.repoId,
              executionHostId: args.defaultHostId
            }
          ]
    ),
    args.filterProjectGroupIds,
    (ref) => projectGroupIdOfPendingCreation(ref, { repoMap: args.repoMap, repoOf: args.repoOf })
  )
}
