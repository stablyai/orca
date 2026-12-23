export type LocalBaseRefRefreshResult = {
  status: 'updated' | 'skipped_dirty_worktree' | 'skipped_not_fast_forward' | 'skipped_error'
  baseRef: string
  localBranch: string
  ownerWorktreePath?: string
  /** A shallow clone hides the shared history, so Git cannot prove local is only behind. */
  shallowHistory?: true
  /** Set when a branch no worktree has checked out has a known count of commits the remote lacks. */
  localOnly?: LocalBaseBranchLocalOnlyCommits
}

export type LocalBaseBranchLocalOnlyCommits = {
  commits: number
  localOid: string
  remoteOid: string
  /** `refs/remotes/<remote>/<branch>`, which Sync rechecks still points at `remoteOid`. Older hosts omit it. */
  remoteTrackingRef?: string
}

export type LocalBaseRefUpdateSuggestion = {
  baseRef: string
  localBranch: string
  behind: number
}

export type WorktreeBaseStatusKind = 'checking' | 'current' | 'drift' | 'base_changed' | 'unknown'

export type WorktreeBaseStatusEvent = {
  repoId: string
  worktreeId: string
  status: WorktreeBaseStatusKind
  base: string
  /** Configured remote name parsed from `base` (longest-prefix match). Absent
   *  when classification skipped optimistic reconcile (e.g. legacy fallback). */
  remote?: string
  behind?: number
  recentSubjects?: string[]
}

export type WorktreeRemoteBranchConflictEvent = {
  repoId: string
  worktreeId: string
  remote: string
  branchName: string
}

export type LocalBaseRefDriftWarning = {
  baseRef: string
  defaultBaseRef: string
  ahead: number
  behind: number
  relation: 'behind' | 'diverged'
}
