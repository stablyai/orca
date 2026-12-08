export type WorkerReadOnlyGitBaseline = {
  kind: 'git'
  head: string | null
  headRef?: string | null
  porcelain: string
  diffHash: string | null
  sharedWorktree: boolean
  dirtyFileHashes?: Record<string, string>
  stagedFileHashes?: Record<string, string>
}

export type WorkerReadOnlyNonGitBaseline = {
  kind: 'non-git'
}

export type WorkerReadOnlyRemoteHostBaseline = {
  kind: 'remote-host'
  hostId: string
}

/** Capture failed in a Git repository (or one Git could not rule out): nothing to compare against. */
export type WorkerReadOnlyUnavailableBaseline = {
  kind: 'unavailable'
  reason: string
}

export type WorkerReadOnlyBaseline =
  | WorkerReadOnlyGitBaseline
  | WorkerReadOnlyNonGitBaseline
  | WorkerReadOnlyRemoteHostBaseline
  | WorkerReadOnlyUnavailableBaseline

export type WorkerReadOnlySessionPolicyStatus = 'enforced' | 'best_effort' | 'unavailable'

export type WorkerReadOnlyGitSnapshotStatus =
  | 'enabled'
  | 'shared_worktree_unverified'
  | 'non_git'
  | 'remote_host_unverified'
  | 'unavailable'

export type WorkerReadOnlyEnforcementLevel =
  | 'session_policy_and_git_snapshot'
  | 'session_policy_only'
  | 'git_snapshot_only'
  | 'shared_worktree_unverified'
  | 'unavailable'

export type WorkerReadOnlyStartReceipt = {
  enabled: true
  enforcement: WorkerReadOnlyEnforcementLevel
  sessionPolicy: WorkerReadOnlySessionPolicyStatus
  gitSnapshot: WorkerReadOnlyGitSnapshotStatus
  gitIgnoredExcluded?: true
  warning?: string
}

export type WorkerReadOnlyViolation = {
  headChanged: boolean
  baselineHead: string | null
  currentHead: string | null
  added: string[]
  modified: string[]
  deleted: string[]
  truncated?: true
  totalCounts?: {
    added: number
    modified: number
    deleted: number
  }
}

export type WorkerReadOnlyVerificationMethod =
  | 'session_policy_and_git_snapshot'
  | 'git_snapshot_only'
  | 'session_policy_only'
  | 'shared_worktree_unverified'
  | 'unavailable'

export type WorkerReadOnlyGitCheckResult =
  | 'clean'
  | 'violation'
  | 'shared_worktree_unverified'
  | 'non_git'
  | 'remote_host_unverified'
  | 'unavailable'

export type WorkerReadOnlyVerificationStatus =
  | 'clean'
  | 'violation'
  | 'shared_worktree_unverified'
  | 'session_policy_only'
  | 'unavailable'

export type WorkerReadOnlyVerification = {
  readonly: true
  method: WorkerReadOnlyVerificationMethod
  gitCheck: WorkerReadOnlyGitCheckResult
  status: WorkerReadOnlyVerificationStatus
  gitIgnoredExcluded?: true
  readonlyViolation?: WorkerReadOnlyViolation
  reason?: string
}
