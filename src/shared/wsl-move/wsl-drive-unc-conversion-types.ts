/** Converting a UNC Windows-drive project to its drive path; desktop-only IPC. */
import type { WslMoveBlocker } from './wsl-move-driver-types'
import type { WslWorktreeRepairBlockedRecord } from './wsl-worktree-repair-types'

export type WslDriveUncConversionRequest = {
  distro: string
  /** The repos to convert; each must be a local UNC project on one of the distro's drives. */
  repoIds: string[]
  folderWorkspaceIds?: string[]
  /** The WSL Git worktrees the user saw and agreed to point at Windows paths; must match the plan. */
  acceptWorktreeLinks?: string[]
}

/** One side of a WSL Git worktree link the conversion rewrites: `file` holds `from`, rewritten to `to`. */
export type WslDriveUncWorktreeLinkSide = { file: string; from: string; to: string }

/**
 * A linked worktree's two links, rewritten together or not at all: `record` is
 * `<commonDir>/worktrees/<id>/gitdir`; `worktree` is the folder's `.git`, null when it already
 * resolves for Git for Windows (relative).
 */
export type WslDriveUncWorktreeLink = {
  record: WslDriveUncWorktreeLinkSide
  worktree: WslDriveUncWorktreeLinkSide | null
}

export type WslDriveUncConversionBlocker =
  /** A conversion is waiting for the restart that runs it. */
  | { kind: 'conversion-pending' }
  /** Not a UNC Windows-drive project Orca can convert in place (wsl-drive-unc-project-scope.ts). */
  | {
      kind: 'not-convertible'
      id: string
      reason:
        | 'not-in-scope'
        | 'mixed-locations'
        | 'not-local'
        | 'duplicate-windows-project'
        | 'overlaps-refused-project'
        | 'not-windows-drive-mount'
    }
  | { kind: 'windows-git-missing' }
  /** The distro's mounts couldn't be read (failed or timed out); retrying may work. */
  | { kind: 'drive-mounts-unreadable' }
  /** WSL Git made these worktrees, and their folders aren't on a Windows drive pointing back at the repo. */
  | {
      kind: 'wsl-authored-worktrees'
      repoId: string
      paths: string[]
      /** Why each can't be taken over; absent from older hosts. */
      records?: WslWorktreeRepairBlockedRecord[]
    }
  /** Worktree records could not be read, so Orca could not verify Windows Git can take the repo. */
  | { kind: 'worktree-links-unreadable'; repoId: string; path: string }
  /** Its saved state can't be re-keyed; `cause` is optional for older hosts. */
  | {
      kind: 'state-conflict'
      detail: string
      /** A project also holds an unconverted repo, or a drive key already holds different data. */
      cause?: 'project-split' | 'differing-saved-data'
      /** The key whose UNC and drive entries differ. */
      key?: string
      /** With 'project-split': the project's local repos not on a Windows drive, when known. */
      repoIds?: string[]
    }

export type WslDriveUncConversionResult =
  /** Journaled with the panes asleep; the app restarts and converts before the window opens. */
  | { outcome: 'restarting'; migrationId: string }
  /** Nothing changed: these WSL Git worktrees would be pointed at Windows paths; ask first. */
  | { outcome: 'confirm-worktree-links'; paths: string[] }
  | { outcome: 'refused'; blockers: WslDriveUncConversionBlocker[] }
  /** Terminals in scope are busy, or could not be put to sleep; nothing changed. */
  | { outcome: 'terminals-blocked'; blockers: WslMoveBlocker[] }
  | { outcome: 'pause-failed'; detail: string }
