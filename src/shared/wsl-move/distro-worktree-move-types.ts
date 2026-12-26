/**
 * A C:\ project's worktrees that WSL Git put inside the distro, and whether each could be made
 * again on the Windows drive by Git for Windows. Checked only; nothing is moved. Desktop-only IPC.
 */

/** Why a worktree stays where it is. Paths are relative to it unless said otherwise. */
export type DistroWorktreeMoveBlocker =
  | { kind: 'folder-missing' | 'folder-unreadable' }
  /** Its `.git` doesn't point back at this project's record. */
  | { kind: 'other-repo' }
  /** `git worktree lock`. */
  | { kind: 'locked' }
  /** Another worktree of this project lies in its folder; `path` is its full path in the distro. */
  | { kind: 'worktree-inside'; path: string }
  | {
      kind: 'operation-in-progress'
      operation: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'git am' | 'bisect'
    }
  /** Changed, staged or untracked files that aren't ignored. */
  | { kind: 'uncommitted-changes' }
  /** Files Git was told not to look at (assume-unchanged, skip-worktree) may hide changes. */
  | { kind: 'hidden-changes'; path: string }
  | { kind: 'no-commit' }
  /** A detached HEAD whose commit no branch or tag holds. */
  | { kind: 'unsaved-commits' }
  | { kind: 'submodules' | 'lfs' | 'content-filter' | 'sparse-checkout' | 'worktree-config' }
  | { kind: 'name-not-allowed'; path: string }
  | { kind: 'names-differ-by-case'; paths: [string, string] }
  | { kind: 'symlinks'; path: string }
  /** `path` is the full Windows path it would get. */
  | { kind: 'path-too-long'; path: string }
  /** New worktrees of this project don't go to a Windows drive. */
  | { kind: 'target-not-on-windows-drive' }
  | { kind: 'no-free-folder' }
  /** A check didn't finish, so nothing is known. */
  | { kind: 'check-failed' }

export type DistroWorktreeMoveCheck = {
  /** The worktree folder as the distro names it. */
  path: string
} & (
  | {
      canMove: true
      /** `refs/heads/…`; null on a detached HEAD. */
      branch: string | null
      commit: string
      /** The full Windows path; nothing is there now. */
      targetPath: string
      /** Ignored files and folders that exist only in the old folder: names, never contents. */
      onlyInOldFolder: { names: string[]; total: number }
    }
  | { canMove: false; blocker: DistroWorktreeMoveBlocker }
)

export type DistroWorktreeMovePlan =
  | { outcome: 'checked'; distro: string; worktrees: DistroWorktreeMoveCheck[] }
  /** The distro isn't running, or may not be; it is never started for this. */
  | { outcome: 'distro-stopped' | 'distro-unverifiable'; distro: string }
  | { outcome: 'windows-git-missing' }
  /** The project's worktree records couldn't all be read, so nothing is known. */
  | { outcome: 'records-unreadable' }
  /** Not a WSL-runtime project with this repo on a Windows drive. */
  | { outcome: 'not-applicable' }
