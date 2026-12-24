import {
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import { isExecutionHostHidden } from '../../execution-host/hidden-remote-hosts'
import type { ProjectWindowScope } from '../project-window-scope'
import type { PendingCreationRef } from '../row-types'
import type { SidebarFeedDomains } from './sidebar-feed-domains'
import type { SidebarFeedIndex } from './sidebar-feed-index'

/** The creations no listed workspace has replaced yet. */
export function feedPendingCreations(
  domains: Pick<SidebarFeedDomains, 'creations'>,
  { workspaces, repoMap }: Pick<SidebarFeedIndex, 'workspaces' | 'repoMap'>,
  projectWindowScope?: ProjectWindowScope,
  hiddenHostIds?: ReadonlySet<ExecutionHostId>,
  defaultHostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): PendingCreationRef[] {
  const listed = new Set(workspaces.map((entry) => entry.worktree.id))
  const hasHidden = hiddenHostIds !== undefined && hiddenHostIds.size > 0
  return projectWindowScope?.kind === 'pending'
    ? []
    : [...domains.creations].flatMap(([creationId, creation]) => {
        if (
          (creation.worktreeId !== undefined && listed.has(creation.worktreeId)) ||
          (projectWindowScope?.kind === 'project' && creation.repoId !== projectWindowScope.repoId)
        ) {
          return []
        }
        if (hasHidden) {
          const repo = repoMap.get(creation.repoId)
          if (repo) {
            const hostId = getWorktreeExecutionHostId({}, repo, defaultHostId)
            if (isExecutionHostHidden(hostId, hiddenHostIds)) {
              return []
            }
          }
        }
        return [{ creationId, repoId: creation.repoId }]
      })
}
