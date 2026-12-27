import { relativePathInsideRoot } from '../../file-access/cross-platform-path'
import { getRepoIdFromWorktreeId, splitWorktreeIdForFilesystem } from '../../worktree/id'
import { FLOATING_TERMINAL_WORKTREE_ID } from './floating-workspace-id'

/** Which project a workspace's own skill belongs to, the same in all of the project's worktrees. */
export function projectIdOfWorkspaceSkill(workspaceId: string, skillFilePath: string): string {
  // Floating chats share one workspace id, so the skill's own file tells their folders apart.
  return workspaceId === FLOATING_TERMINAL_WORKTREE_ID
    ? skillFilePath
    : getRepoIdFromWorktreeId(workspaceId)
}

// Each worktree has its own copy of a project's skill file; the relative path is the same in all of them.
export function skillPathInWorkspace(path: string, workspaceId: string | null): string {
  return (workspaceId ? relativePathInWorkspace(path, workspaceId) : null) || path
}

export function isPathInWorkspace(path: string, workspaceId: string): boolean {
  return Boolean(relativePathInWorkspace(path, workspaceId))
}

function relativePathInWorkspace(path: string, workspaceId: string): string | null {
  const root = splitWorktreeIdForFilesystem(workspaceId)?.worktreePath
  return root ? relativePathInsideRoot(root, path) : null
}
