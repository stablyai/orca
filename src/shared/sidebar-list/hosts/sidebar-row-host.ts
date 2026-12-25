import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import type { Worktree } from '../../worktree/types'
import type { RenderableFolderWorkspace } from '../folders/folder-workspace-lanes'
import type { WorktreeOccurrencePlan } from '../lineage/worktree-occurrence-plan'
import type { RepoOfWorktree } from '../row-types'
import { getFolderWorkspaceHostId } from './folder-workspace-host-id'

export type SidebarOccurrencePlan = WorktreeOccurrencePlan<Worktree> & {
  /** The host a row runs on. A nested row is drawn in its top ancestor's host section. */
  hostIdOf: (row: Worktree) => ExecutionHostId
}

export function createSidebarRowHostLookup(
  folderPairByIdentity: ReadonlyMap<string, RenderableFolderWorkspace>,
  repoOf: RepoOfWorktree,
  defaultHostId: ExecutionHostId
): SidebarOccurrencePlan['hostIdOf'] {
  return (row) => {
    const folder = folderPairByIdentity.get(getWorktreeHostIdentity(row))
    return folder
      ? getFolderWorkspaceHostId(folder.folderWorkspace, folder.projectGroup, defaultHostId)
      : getWorktreeExecutionHostId(row, repoOf(row), defaultHostId)
  }
}
