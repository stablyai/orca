/**
 * A C:\ project's worktrees that WSL Git put inside the distro, and whether each could be made
 * again on the Windows drive by Git for Windows; and their move there. Desktop-only IPC.
 */

import type { WslDriveProjectBlocker } from './wsl-drive-project-types'
import type { WslWorktreeRepairBlockedRecord } from './wsl-worktree-repair-types'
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
  /** A check didn't finish, so nothing is known. `gitMessage` is one line the distro's Git printed. */
  | { kind: 'check-failed'; gitMessage?: string }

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
  /** Open ones have to be closed before the move. */
  isOpen: boolean
}

/** `chats` is null when the saved chats couldn't be read. */
export type DistroWorktreeMovePlan =
  | {
      outcome: 'checked'
      distro: string
      worktrees: DistroWorktreeMoveCheck[]
      chats: DistroWorktreeChat[] | null
      /** Other checkouts Orca knows inside one of these folders; they stay there. */
      nestedCheckouts: string[]
      /** Workspaces WSL Git made on the drive, as it names them; absent when there are none. */
      onDrive?: {
        /** The move switches these to Git for Windows as well. */
        paths: string[]
        /** Git for Windows can't take these over, so nothing can move. */
        blocked: WslWorktreeRepairBlockedRecord[]
      }
    }
  /** The distro isn't running, or may not be; it is never started for this. */
  | { outcome: 'distro-stopped' | 'distro-unverifiable'; distro: string }
  | { outcome: 'windows-git-missing' }
  /** Git for Windows older than 2.33 can't mark a new worktree as the move's own. */
  | { outcome: 'windows-git-too-old'; version: string }
  /** The project's worktree records couldn't all be read, so nothing is known. */
  | { outcome: 'records-unreadable' }
  /** Not a WSL-runtime project with its repos on a Windows drive. */
  | { outcome: 'not-applicable' }

/** A move Orca took back, but not completely here, because a folder was changed meanwhile. */
export type LeftDistroWorktree = {
  /** The old folder as the distro names it. */
  path: string
  targetPath: string
  branch: string | null
  /** False when Orca had removed the new folder again. */
  hasNewFolder: boolean
  /** The old folder has its branch; only the new folder stayed, with files that aren't Orca's. */
  branchIsBack?: true
}

/** What a move left behind, until the user dismisses it. */
export type DistroWorktreeMoveNotice =
  | FinishedDistroWorktreeMoveNotice
  | { kind: 'not-given-back'; migrationId: string; distro: string; worktrees: LeftDistroWorktree[] }

export type FinishedDistroWorktreeMoveNotice = {
  kind: 'moved'
  migrationId: string
  distro: string
  worktrees: {
    /** The old folder as the distro names it. */
    path: string
    targetPath: string
    onlyInOldFolder: { names: string[]; total: number }
  }[]
  /** The user asked for `core.autocrlf` in the repos, and it couldn't be written. */
  lineEndingsNotSet?: boolean
  /** Those repos' folders, when known. */
  lineEndingsNotSetIn?: string[]
}

/** What the user confirmed, as the check reported it. */
export type DistroWorktreeMoveRequest = {
  projectId: string
  /** Every worktree the project has in the distro: they move together or not at all. */
  worktrees: { path: string; branch: string | null; commit: string; targetPath: string }[]
  /** Also writes Git for Windows' `core.autocrlf` into the repos, as the switch without a move does. */
  alignLineEndings: boolean
}

/** What became of one confirmed worktree; the old folder and its files stay in every case. */
export type MovedDistroWorktreeOutcome = { path: string } & (
  | { outcome: 'checked-out' }
  /** No longer as confirmed, or can't move any more, so none of them moved. */
  | { outcome: 'changed'; check: DistroWorktreeMoveCheck }
  /**
   * The old folder has its branch again, or another one the user chose. `detail` is why, on the
   * worktree that stopped the move.
   */
  | { outcome: 'put-back'; detail: string | null }
  | ({ outcome: 'left'; detail: string | null } & Omit<LeftDistroWorktree, 'path'>)
)

export type DistroWorktreeMoveResult =
  | Exclude<DistroWorktreeMovePlan, { outcome: 'checked' }>
  /** An earlier move waits for the next start. */
  | { outcome: 'move-pending' }
  | { outcome: 'changed'; worktrees: DistroWorktreeMoveCheck[] }
  /** Git for Windows couldn't take the project over even with these worktrees moved. */
  | { outcome: 'project-blocked'; blockers: WslDriveProjectBlocker[] }
  /** The same, for workspaces WSL Git made on the drive. */
  | { outcome: 'drive-worktrees-blocked'; records: WslWorktreeRepairBlockedRecord[] }
  /**
   * An agent runs or sleeps there, or a chat is open: it could not go on in another folder. The
   * folders say where, since it may be a folder project inside a listed worktree.
   */
  | { outcome: 'agents-open'; openChats: string[]; folders: string[] }
  /** Orca saved different data under the old and the new folder. */
  | { outcome: 'saved-data-conflict'; detail: string }
  | { outcome: 'terminals-blocked'; blockers: WslMoveBlocker[] }
  | { outcome: 'pause-failed'; detail: string }
  /** All moved. */
  | { outcome: 'restarting' }
  /** Git couldn't go on or back; the next startup settles it. */
  | { outcome: 'restarting-unsettled'; detail: string }
  | { outcome: 'not-moved'; worktrees: MovedDistroWorktreeOutcome[] }
