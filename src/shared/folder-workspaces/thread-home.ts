import { projectGroupIdFromRepoId } from './folder-workspace-worktree'

// A create request for the host's singleton, never a persisted project ID.
export const THREAD_HOME_REQUEST = 'orca:thread-home'

// Older profiles normalize unknown origins to manual but preserve group IDs.
export const THREAD_HOME_GROUP_PREFIX = 'thread-home-'

export function isThreadHomeRequestOrGroup(id: string) {
  return id === THREAD_HOME_REQUEST || id.startsWith(THREAD_HOME_GROUP_PREFIX)
}

/** The row of a computer's folder for threads without a project. */
export function isThreadHomeWorktree({ repoId }: { repoId: string }): boolean {
  return isThreadHomeRequestOrGroup(projectGroupIdFromRepoId(repoId) ?? '')
}
