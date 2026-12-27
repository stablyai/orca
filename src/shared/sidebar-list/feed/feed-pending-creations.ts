import type { ProjectWindowScope } from '../project-window-scope'
import type { PendingCreationRef } from '../row-types'
import type { SidebarFeedDomains } from './sidebar-feed-domains'
import type { SidebarFeedIndex } from './sidebar-feed-index'

/** The creations no listed workspace has replaced yet. */
export function feedPendingCreations(
  domains: Pick<SidebarFeedDomains, 'creations'>,
  { workspaces }: Pick<SidebarFeedIndex, 'workspaces'>,
  projectWindowScope?: ProjectWindowScope
): PendingCreationRef[] {
  const listed = new Set(workspaces.map((entry) => entry.worktree.id))
  return projectWindowScope?.kind === 'pending'
    ? []
    : [...domains.creations].flatMap(([creationId, creation]) =>
        (creation.worktreeId !== undefined && listed.has(creation.worktreeId)) ||
        (projectWindowScope?.kind === 'project' && creation.repoId !== projectWindowScope.repoId)
          ? []
          : [{ creationId, repoId: creation.repoId }]
      )
}
