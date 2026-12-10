import type { GitStatusResult } from './git-status-types'

/** A batch read of the working-tree status of repositories nested in one registered worktree. */
export type NestedRepositoryStatusRequest = {
  /** The registered worktree that contains every repository path. */
  rootPath: string
  repositoryPaths: string[]
  connectionId?: string
}

export type NestedRepositoryStatusEntry = {
  repositoryPath: string
  status?: GitStatusResult
  error?: string
}

export type NestedRepositoryStatusResult = {
  entries: NestedRepositoryStatusEntry[]
}

/** Index operations a nested repository supports; each takes paths relative to that repository. */
export type NestedRepositoryIndexAction = 'stage' | 'unstage' | 'discard'

export type NestedRepositoryIndexRequest = {
  /** The registered worktree that authorizes touching the nested repository. */
  rootPath: string
  repositoryPath: string
  filePaths: string[]
  action: NestedRepositoryIndexAction
  connectionId?: string
}

export type NestedRepositoryCommitRequest = {
  rootPath: string
  repositoryPath: string
  message: string
  connectionId?: string
}
