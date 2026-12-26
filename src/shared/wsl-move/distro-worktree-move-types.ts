/**
 * A C:\ project's worktrees that WSL Git put inside the distro, and whether each could be made
 * again on the Windows drive by Git for Windows. Checked only; nothing is moved. Desktop-only IPC.
 */

import type { WslMoveBlocker } from './wsl-move-driver-types'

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
  /** `core.fileMode` is on, and Windows can't keep this file executable: it would look changed. */
  | { kind: 'executable-file'; path: string }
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

/**
 * A chat saved for a worktree, open or closed. Agents find a conversation by its folder, so after a
 * move it may not be continuable.
 */
export type DistroWorktreeChat = {
  /** The worktree folder as the distro names it. */
  path: string
  name: string | null
}

/** `chats` is null when the saved chats couldn't be read. */
export type DistroWorktreeMovePlan =
  | {
      outcome: 'checked'
      distro: string
      worktrees: DistroWorktreeMoveCheck[]
      chats: DistroWorktreeChat[] | null
    }
  /** The distro isn't running, or may not be; it is never started for this. */
  | { outcome: 'distro-stopped' | 'distro-unverifiable'; distro: string }
  | { outcome: 'windows-git-missing' }
  /** The project's worktree records couldn't all be read, so nothing is known. */
  | { outcome: 'records-unreadable' }
  /** Not a WSL-runtime project with this repo on a Windows drive. */
  | { outcome: 'not-applicable' }

/** What the user confirmed, as the check reported it. */
export type DistroWorktreeMoveRequest = {
  projectId: string
  repoId: string
  worktrees: { path: string; branch: string | null; commit: string; targetPath: string }[]
}

/** What became of one confirmed worktree; the old folder and its files stay in every case. */
export type DistroWorktreeMoveOutcome =
  /** The new folder is complete; saved state still names the old one. */
  | { outcome: 'checked-out'; migrationId: string }
  /** The worktree is no longer as confirmed, or can't move any more; nothing changed. */
  | { outcome: 'changed'; check: DistroWorktreeMoveCheck }
  /** Git refused, and the old folder has its branch again. */
  | { outcome: 'put-back'; detail: string }
  /** Someone changed a folder meanwhile, so Orca left both as they are. */
  | { outcome: 'left'; detail: string }

export type MovedDistroWorktreeOutcome = { path: string } & (
  | DistroWorktreeMoveOutcome
  | { outcome: 'unsettled'; detail: string }
)

export type DistroWorktreeMoveResult =
  | Exclude<DistroWorktreeMovePlan, { outcome: 'checked' }>
  /** An earlier move waits for the next start. */
  | { outcome: 'move-pending' }
  | { outcome: 'changed'; worktrees: DistroWorktreeMoveCheck[] }
  /** An agent runs or sleeps there, or a chat is open: it could not go on in another folder. */
  | { outcome: 'agents-open'; openChats: string[] }
  /** Orca saved different data under the old and the new folder. */
  | { outcome: 'saved-data-conflict'; detail: string }
  | { outcome: 'terminals-blocked'; blockers: WslMoveBlocker[] }
  | { outcome: 'pause-failed'; detail: string }
  | {
      /** `restarting`: at least one moved, or waits for a startup to settle it. */
      outcome: 'restarting' | 'not-moved'
      worktrees: MovedDistroWorktreeOutcome[]
    }
