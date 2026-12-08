/**
 * The "Repair" action for worktree records the other side's Git wrote: the move's
 * `windows-git-worktrees` refusal (repaired by the WSL host's Git) and a C:\ project's
 * `wsl-authored-worktrees` blocker (repaired by Git for Windows). Desktop-only IPC.
 */
export type WslWorktreeRepairResult =
  | {
      outcome: 'repaired'
      /** Worktrees whose links now name paths this Git can follow; 0 when nothing needed it. */
      repaired: number
      /** Records whose worktree folder is gone or out of reach; left as they are, never deleted. */
      left: number
    }
  /** The distro isn't running; Repair never starts it. */
  | { outcome: 'distro-stopped'; distro: string }
  /** `detail` is for logs, never shown. */
  | { outcome: 'failed'; detail: string }

/** The move dialog's repair of a mapped-drive repo whose worktrees Git for Windows recorded. */
export type WslMoveWorktreeRepairRequest = { distro: string; repoId: string }

/** A C:\ project's repair of the worktrees WSL Git recorded, so Git for Windows can use them. */
export type WslDriveProjectWorktreeRepairRequest = {
  projectId: string
  repoId: string
}
