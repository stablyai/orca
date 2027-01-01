import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import {
  getFolderWorkspaceHostIdentity,
  getFolderWorkspaceWorktree
} from '../../folder-workspaces/folder-workspace-worktree'
import type { Worktree } from '../../worktree/types'

/** A folder record's activity stays 0 until a terminal runs there; its creation counts, as a worktree's does. */
export function folderWorkspaceActivityAt(lastActivityAt: number, createdAt = 0): number {
  return Math.max(lastActivityAt, createdAt)
}

/** The row a folder workspace sorts as, under the rules worktrees follow. */
export function getFolderWorkspaceSortRow(folderWorkspace: FolderWorkspace): Worktree {
  const row = getFolderWorkspaceWorktree(folderWorkspace)
  const lastActivityAt = folderWorkspaceActivityAt(row.lastActivityAt, row.createdAt)
  return lastActivityAt === row.lastActivityAt ? row : { ...row, lastActivityAt }
}

/** Folder workspaces in the order of their ranked host identities; unranked ones last. */
export function orderFolderWorkspaces(
  folderWorkspaces: readonly FolderWorkspace[],
  rankedIdentities: readonly string[]
): FolderWorkspace[] {
  const rankByIdentity = new Map(rankedIdentities.map((identity, rank) => [identity, rank]))
  return folderWorkspaces
    .map((folderWorkspace) => ({
      folderWorkspace,
      rank:
        rankByIdentity.get(getFolderWorkspaceHostIdentity(folderWorkspace)) ??
        rankedIdentities.length
    }))
    .sort((left, right) => left.rank - right.rank)
    .map(({ folderWorkspace }) => folderWorkspace)
}
