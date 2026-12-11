import type { GitStatusResult } from './git-status-types'
import type { GitStageWorktreeScope } from '../paths/git-stage-worktree-scope'
import type { ConflictResolution } from '../../source-control/listing/source-control-entry-actions'

/** A batch read of the working-tree status of repositories nested in one registered worktree. */
export type NestedRepositoryStatusRequest = {
  /** The registered worktree that contains every repository path. */
  rootPath: string
  repositoryPaths: string[]
  /** Reuse cached line stats: background polls must not recompute numstat for every repository. */
  reuseLineStats?: boolean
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
  /** Stage every change inside the repository when the status listing omitted rows past its cap. */
  scope?: GitStageWorktreeScope
  connectionId?: string
}

export type NestedRepositoryCommitRequest = {
  rootPath: string
  repositoryPath: string
  message: string
  connectionId?: string
}

export type NestedRepositoryResolveConflictRequest = {
  rootPath: string
  repositoryPath: string
  filePath: string
  resolution: ConflictResolution
  connectionId?: string
}

export type NestedRepositoryPushRequest = {
  rootPath: string
  repositoryPath: string
  connectionId?: string
}
