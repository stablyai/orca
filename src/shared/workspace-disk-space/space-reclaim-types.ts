/** Where a reclaim candidate is listed in Space; the group decides which action it may offer. */
export type SpaceReclaimGroup =
  | 'idle-worktree'
  | 'unmanaged-worktree'
  | 'stray-folder'
  | 'orca-cache'
  | 'big-folder'
  | 'kept-work'

export type SpaceReclaimReason =
  | 'clean-pushed-idle'
  | 'not-managed-clean-pushed'
  | 'not-a-worktree'
  | 'broken-worktree'
  | 'update-cache'
  | 'chat-scratch'
  | 'big-cache'
  | 'uncommitted'
  | 'unpushed'
  | 'git-unknown'

/** remove-worktree runs the client's own worktree removal; the others run on the host. */
export type SpaceReclaimAction = 'remove-worktree' | 'remove-unmanaged' | 'clear-cache'

export type SpaceReclaimCandidate = {
  id: string
  group: SpaceReclaimGroup
  reason: SpaceReclaimReason
  action: SpaceReclaimAction | null
  path: string
  displayName: string
  sizeBytes: number | null
  /** Whole days since the last activity Orca saw, or since the folder last changed. */
  idleDays: number | null
  /** Set for Orca's own worktrees, in the host's own id spelling (repoId::path). */
  worktreeId?: string
  repoDisplayName?: string
  branch?: string
}

export type SpaceReclaimDisk = { path: string; freeBytes: number; totalBytes: number }

export type SpaceReclaimScanResult = {
  /** Names this scan's plans; an apply must send it back. */
  scanId: string
  scannedAt: number
  idleDays: number
  disk: SpaceReclaimDisk | null
  candidates: SpaceReclaimCandidate[]
}

export type SpaceReclaimApplyResult =
  | { ok: true; freedBytes: number | null }
  | { ok: false; reason: 'not-found' | 'has-work' | 'failed'; message: string }
