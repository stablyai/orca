import { projectGroupIdFromRepoId } from './folder-workspace-worktree'
import { isThreadHomeRequestOrGroup } from './thread-home'

// Not in `thread-home`: mobile loads that file first, and iOS 15 cannot parse what this one imports.
/** The row of a computer's folder for threads without a project. */
export function isThreadHomeWorktree({ repoId }: { repoId: string }): boolean {
  return isThreadHomeRequestOrGroup(projectGroupIdFromRepoId(repoId) ?? '')
}
