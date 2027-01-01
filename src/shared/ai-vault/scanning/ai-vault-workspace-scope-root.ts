import type { Worktree } from '../../worktree/types'

/** Agents start at the task folder root when there is one, so it owns the workspace's sessions. */
export function aiVaultWorkspaceScopeRoot(
  workspace: Pick<Worktree, 'path' | 'taskFolderRoot'>
): string {
  return workspace.taskFolderRoot || workspace.path
}
