/** Converting a UNC Windows-drive project to its drive path (D1c); desktop-only IPC. */
import type { WslMoveBlocker } from './wsl-move-driver-types'

export type WslDriveUncConversionRequest = {
  distro: string
  /** The repos to convert; each must be a local UNC project on one of the distro's drives. */
  repoIds: string[]
  folderWorkspaceIds?: string[]
  /** The user saw which WSL Git worktrees the conversion points at Windows paths, and agreed. */
  acceptWorktreeLinks?: boolean
}

/** A WSL Git worktree link D1c rewrites: `file` holds `from`, and is rewritten to `to`. */
export type WslDriveUncWorktreeLink = {
  /** `record`: `<commonDir>/worktrees/<id>/gitdir`; `worktree`: the worktree's `.git` file. */
  kind: 'record' | 'worktree'
  file: string
  from: string
  to: string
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
  | { kind: 'wsl-authored-worktrees'; repoId: string; paths: string[] }
  /** Its saved state can't be re-keyed; `cause` is optional for older hosts. */
  | {
      kind: 'state-conflict'
      detail: string
      /** A project also holds an unconverted repo, or a drive key already holds different data. */
      cause?: 'project-split' | 'differing-saved-data'
      /** The key whose UNC and drive entries differ. */
      key?: string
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
