/**
 * The "Repair" action for worktree records the other side's Git wrote: the move's
 * `windows-git-worktrees` refusal (repaired by the WSL host's Git) and a C:\ project's
 * `wsl-authored-worktrees` blocker (repaired by Git for Windows). Desktop-only IPC.
 */
/** A worktree record Repair can't fix; unless the project runs on Windows, one on a drive stops them all. */
export type WslWorktreeRepairBlockedRecord = {
  /** The worktree folder as the Git that wrote the record names it. */
  path: string
  /**
   * `missing`: nothing is at the path. `unreadable`: the folder or its `.git` couldn't be read
   * (permissions, a drive error), so it may still exist. `other-repo`: the folder's `.git` points
   * at another repository's record.
   */
  reason: 'missing' | 'unreadable' | 'out-of-reach' | 'other-repo'
}

export type WslWorktreeRepairResult =
  | {
      outcome: 'repaired'
      /** Worktrees whose links now name paths this Git can follow; 0 when nothing needed it. */
      repaired: number
      /** Worktrees still linked for the other Git after some were repaired, as that Git names them. */
      remaining?: string[]
      /** Worktrees inside the distro, which Repair leaves alone: only a move brings them to Windows. */
      skipped?: string[]
      /** On Windows only, where these don't stop the others: worktrees Repair couldn't fix. */
      notRepaired?: WslWorktreeRepairBlockedRecord[]
    }
  /** All or nothing: some record can't be repaired, so none was touched. */
  | {
      outcome: 'blocked'
      /** Which Git wrote the records, so the user runs `git worktree remove` with that one. */
      createdBy: 'git-for-windows' | 'wsl-git'
      records: WslWorktreeRepairBlockedRecord[]
    }
  /**
   * Git older than 2.31 can't infer a broken worktree's backlink, so its repair can't fix these
   * links. `distro` null means Git for Windows.
   */
  | { outcome: 'git-too-old'; distro: string | null; version: string }
  /** The distro isn't running; Repair never starts it. */
  | { outcome: 'distro-stopped'; distro: string }
  /** The project is linked to another host, whose paths Repair never looks up on this computer. */
  | { outcome: 'other-host' }
  /** The repository's own worktree records at `path` couldn't be read, so nothing is known about them. */
  | { outcome: 'records-unreadable'; path: string }
  /** `detail` is for logs, never shown. */
  | { outcome: 'failed'; detail: string }

/** The move dialog's repair of a mapped-drive repo whose worktrees Git for Windows recorded. */
export type WslMoveWorktreeRepairRequest = { distro: string; repoId: string }

/** A C:\ project's repair of the worktrees WSL Git recorded, so Git for Windows can use them. */
export type WslDriveProjectWorktreeRepairRequest = {
  projectId: string
  repoId: string
  /** `windows` is allowed without WSL hosts, as its conversion is; defaults to `windows-git`. */
  target?: 'windows-git' | 'windows'
}

/** Git 2.31 added `worktree repair`'s backlink inference, which a link from the other side needs. */
const WORKTREE_REPAIR_MIN = [2, 31] as const

export const gitTooOldForWorktreeRepair = (versionOutput: string): string | null =>
  gitVersionOlderThan(versionOutput, WORKTREE_REPAIR_MIN)

/** The version from `git --version` when it is older than `min`; null when new enough or unknown. */
export function gitVersionOlderThan(
  versionOutput: string,
  min: readonly [major: number, minor: number]
): string | null {
  const match = /git version (\d+)\.(\d+)(\S*)/.exec(versionOutput)
  if (!match) {
    return null
  }
  const [major, minor] = [Number(match[1]), Number(match[2])]
  const old = major < min[0] || (major === min[0] && minor < min[1])
  return old ? `${match[1]}.${match[2]}${match[3]}` : null
}
