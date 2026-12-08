import type { DeletedWorkspacesLimit } from '../../workspace/deleted-workspaces'

export type WorktreeDeletionPreferences = {
  /** Worktree deletion removes the working directory, so confirmation is on by default. */
  skipDeleteWorktreeConfirm: boolean
  /** Opt-in: workspace deletion discards changes and may waive terminal-stop verification. */
  alwaysForceDeleteWorktrees?: boolean
  /** Opt-in: delete preserved local branches after workspace removal. */
  alwaysForceDeletePreservedBranches?: boolean
  /** Number of recently deleted workspaces kept before FIFO permanent removal. */
  deletedWorkspacesLimit?: DeletedWorkspacesLimit
}
