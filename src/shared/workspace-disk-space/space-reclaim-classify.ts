import type {
  SpaceReclaimAction,
  SpaceReclaimGroup,
  SpaceReclaimReason
} from './space-reclaim-types'

const DAY_MS = 24 * 60 * 60 * 1000
export const DEFAULT_SPACE_RECLAIM_IDLE_DAYS = 7
export const SPACE_RECLAIM_IDLE_DAY_CHOICES = [1, 3, 7, 14, 30] as const

/** Git facts for one checkout; null where git could not tell (never read as clean). */
export type SpaceReclaimGitState = {
  dirty: boolean | null
  /** Commits on HEAD that no remote-tracking ref reaches. */
  unpushedCommits: number | null
}

export type SpaceReclaimWorktreeInput = {
  managed: boolean
  isMainWorktree: boolean
  git: SpaceReclaimGitState
  lastActivityAt: number
  now: number
  idleDays: number
}

export type SpaceReclaimClassification = {
  group: SpaceReclaimGroup
  reason: SpaceReclaimReason
  action: SpaceReclaimAction | null
}

export function spaceReclaimIdleDays(lastActivityAt: number, now: number): number {
  return Math.max(0, Math.floor((now - lastActivityAt) / DAY_MS))
}

export function normalizeSpaceReclaimIdleDays(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 365
    ? value
    : DEFAULT_SPACE_RECLAIM_IDLE_DAYS
}

/**
 * Whether a checkout may be offered for removal. Dirty, unpushed or unreadable checkouts are only
 * ever listed as kept work; Orca's own worktrees in use within idleDays are not listed at all.
 */
export function classifySpaceReclaimWorktree(
  input: SpaceReclaimWorktreeInput
): SpaceReclaimClassification | null {
  if (input.isMainWorktree) {
    return null
  }
  const idle = input.now - input.lastActivityAt >= input.idleDays * DAY_MS
  if (input.managed && !idle) {
    return null
  }
  const { dirty, unpushedCommits } = input.git
  if (dirty === null || unpushedCommits === null) {
    return { group: 'kept-work', reason: 'git-unknown', action: null }
  }
  if (dirty) {
    return { group: 'kept-work', reason: 'uncommitted', action: null }
  }
  if (unpushedCommits > 0) {
    return { group: 'kept-work', reason: 'unpushed', action: null }
  }
  return input.managed
    ? { group: 'idle-worktree', reason: 'clean-pushed-idle', action: 'remove-worktree' }
    : {
        group: 'unmanaged-worktree',
        reason: 'not-managed-clean-pushed',
        action: 'remove-unmanaged'
      }
}

export const LOW_DISK_FREE_MIB = 10 * 1024
export const LOW_DISK_FREE_RATIO = 0.1

/** Low when under 10 GiB free, or under 10 % of the volume when its size is known. */
export function isLowDisk(freeMib: number | null, totalMib: number | null | undefined): boolean {
  if (freeMib === null || !Number.isFinite(freeMib)) {
    return false
  }
  if (freeMib < LOW_DISK_FREE_MIB) {
    return true
  }
  return typeof totalMib === 'number' && totalMib > 0 && freeMib < totalMib * LOW_DISK_FREE_RATIO
}
