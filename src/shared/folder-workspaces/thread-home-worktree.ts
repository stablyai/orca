import { projectGroupIdFromRepoId } from './folder-workspace-worktree'
import { isThreadHomeRequestOrGroup, isThreadWorkspaceId } from './thread-home'
import { parseWorkspaceKey } from '../workspace/identity/workspace-scope'

// Not in `thread-home`: mobile loads that file first, and iOS 15 cannot parse what this one imports.
/** The row of a computer's folder for threads without a project. */
export function isThreadHomeWorktree({ repoId }: { repoId: string }): boolean {
  return isThreadHomeRequestOrGroup(projectGroupIdFromRepoId(repoId) ?? '')
}

/** A terminal in a folder the user already has: removing it leaves the folder alone. */
export function isStandaloneTerminalWorktree(worktree: { standaloneTerminal?: true }): boolean {
  return worktree.standaloneTerminal === true
}

/** A thread in the folder Orca made for it, unlike the "No project" folder that older threads share. */
export function isThreadWorktree(worktree: { id: string; repoId: string; path: string }): boolean {
  const scope = parseWorkspaceKey(worktree.id)
  const segments = worktree.path.split(/[\\/]/)
  return (
    scope?.type === 'folder' &&
    isThreadHomeWorktree(worktree) &&
    isThreadWorkspaceId(scope.folderWorkspaceId) &&
    segments.at(-2) === 'threads' &&
    segments.at(-1) === scope.folderWorkspaceId
  )
}
