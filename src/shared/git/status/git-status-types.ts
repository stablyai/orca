export type GitFileStatus = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'copied'
export type GitStagingArea = 'staged' | 'unstaged' | 'untracked'
export type GitConflictKind =
  | 'both_modified'
  | 'both_added'
  | 'both_deleted'
  | 'added_by_us'
  | 'added_by_them'
  | 'deleted_by_us'
  | 'deleted_by_them'

export type GitConflictResolutionStatus = 'unresolved' | 'resolved_locally'
export type GitConflictStatusSource = 'git' | 'session'
export type GitConflictOperation = 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'unknown'
/**
 * autostashConflict: the rebase landed but Git kept the reapplied local edits in the stash.
 * integratedUpstreamOid: the upstream tip, present only when it was already in the rebased branch
 * (so the remote now holds just old copies); older hosts omit it.
 */
export type RebaseFromBaseResult = {
  autostashConflict?: boolean
  integratedUpstreamOid?: string
  // Resulting HEAD after a proven Orca rebase, so collision recovery can check whether local moved.
  headOid?: string
}
/** autostashConflict: the pull landed but Git kept the reapplied local edits in the stash. Older hosts omit it. */
export type GitPullResult = {
  autostashConflict?: boolean
}
/** inspect: read the current stop only; continue: run git rebase --continue at that stop. */
export type ContinueRebaseAction = 'continue' | 'inspect'
/** One stop of one rebase run (incarnation = onto + orig-head). Continue refuses any other. */
export type RebaseStopToken = {
  head: string | null
  step: string | null
  incarnation: string | null
}
/**
 * conflicted: stopped on a later commit's conflict. empty: Git says this step has nothing to
 * commit. stopped: Git paused for another reason (e.g. an interactive edit). stale: the rebase
 * is no longer at the stop the caller saw, so nothing ran.
 */
export type ContinueRebaseOutcome =
  | 'inspected'
  | 'completed'
  | 'completed_autostash_conflict'
  | 'conflicted'
  | 'empty'
  | 'stopped'
  | 'failed'
  | 'not_rebasing'
  | 'stale'
/** expected binds Continue to the stop the user was shown. */
export type ContinueRebaseRequest = {
  expected?: RebaseStopToken
}
export type ContinueRebaseResult = {
  outcome: ContinueRebaseOutcome
  // Git's own output, kept for diagnostics.
  message?: string
  /** Set only when `message` is Orca's own sentence; readers translate by it. */
  messageCode?: string
  // The stop the rebase is at after this call, when it is still paused.
  stop?: RebaseStopToken
  indexObservation?: string
  hasStagedChanges?: boolean
  // Branch the rebase updates (head-name); null when detached.
  branch?: string | null
  // Set when this Continue finished a rebase Orca started over an integrated upstream tip.
  integratedUpstreamOid?: string
  // Resulting HEAD when this Continue finished a proven Orca rebase.
  headOid?: string
}
export type GitSubmoduleStatus = {
  commitChanged: boolean
  trackedChanges: boolean
  untrackedChanges: boolean
  // Effective submodule.recurse makes parent restore reset the checkout; older hosts omit it.
  restoreRecurses?: boolean
}

export type GitExecutableBitChange = { executableBitChange?: 'added' | 'removed' }

// Legacy consumers may use modified styling, but unresolved conflicts must not offer file-dependent diff/drag/edit actions: both_deleted may have no file.
// This applies outside Source Control too (explorer/tab badges). Renderer alone stamps conflictStatusSource: git for live u rows, session for resolved locally.
export type GitUncommittedEntry = GitExecutableBitChange & {
  path: string
  status: GitFileStatus
  area: GitStagingArea
  oldPath?: string
  // Porcelain v2 hI: an index rewrite can keep the status letters, so open diffs compare this to reload. Older hosts omit it.
  indexOid?: string
  // Executables and symlinks can share a regular file's blob. Omit the default 100644 mode.
  indexMode?: string
  conflictKind?: GitConflictKind
  conflictStatus?: GitConflictResolutionStatus
  conflictStatusSource?: GitConflictStatusSource
  submodule?: GitSubmoduleStatus
  // Submodule-internal entries carry the parent-relative submodule root for diff routing and read-only gating; parent staging cannot modify them.
  submoduleRoot?: string
  // An expanded row from the child's index, distinct from a staged change to the parent's gitlink.
  stagedInSubmodule?: boolean
  // Counts describe this staging area; untracked contents are additions. Undefined means binary or unavailable.
  added?: number
  removed?: number
}

export type GitStatusEntry = GitUncommittedEntry

// Merge base → working tree, deduplicated, so committing doesn't move it.
// Matches the per-file rows rather than git: binary and >2MB untracked count zero.
// `mergeBase` echoes the common ancestor OID to reject stale totals.
export type GitBranchLineTotal = {
  added: number
  removed: number
  mergeBase: string
  // Path-heuristic buckets of added/removed; generated wins on overlap. Optional
  // for pre-split hosts (absent = unknown, not zero).
  test?: { added: number; removed: number }
  generated?: { added: number; removed: number }
}

export type GitStatusResult = {
  entries: GitStatusEntry[]
  conflictOperation: GitConflictOperation
  rebaseIndexObservation?: string
  // Which paused run this is (see readOperationRunIdentity). Current hosts set it whenever an
  // operation is paused: a string, or null when it can't be read reliably. Absent from older hosts.
  operationRunIdentity?: string | null
  head?: string
  branch?: string
  // True when Git's effective core.ignorecase is enabled; omitted when false, unreadable, or on older hosts.
  ignoreCase?: boolean
  // Reuse porcelain v2 upstream/ahead/behind metadata to avoid two extra refresh subprocesses.
  upstreamStatus?: GitUpstreamStatus
  ignoredPaths?: string[]
  // Stop oversized Git output before buffering can crash. entries keeps the first limit rows plus staged and conflicted index rows past them; statusLength counts rows seen before stopping.
  // Optional for older consumers; didHitLimit drives the SCM too-many-changes state.
  didHitLimit?: boolean
  statusLength?: number
  /** Number of rows retained before supplemental index reads. Absent on older hosts. */
  statusLimit?: number
  // Only computed when the request carried a merge-base OID (the renderer's
  // visibility gate). Omission means deferred, skipped, or an older host.
  branchLineTotal?: GitBranchLineTotal
  // Explicitly invalidates a previously published total for this merge-base OID.
  // Kept separate so older hosts/clients remain compatible with omitted totals.
  branchLineTotalUnavailable?: string
  // Git's error when status could not be read; empty entries then do not mean a clean tree.
  readError?: string
  // Distinguishes a folder project from a Git checkout reporting the same error after losing .git.
  folderProject?: boolean
  // Commit-range rows of a submodule are missing, but its working rows in entries are complete. Older hosts omit it.
  submoduleRangeReadError?: string
}

// Without hasUpstream, ahead/behind 0/0 are placeholders, not proof of sync. Explicit upstream refreshes can fail independently of worktree status.
export type GitUpstreamStatus = {
  hasUpstream: boolean
  upstreamName?: string
  ahead: number
  behind: number
  /** True when push can target configured branch push metadata even though
   * upstream/ahead-behind cannot be resolved. */
  hasConfiguredPushTarget?: boolean
  // Rebases can leave older patch-equivalent upstream commits; pulling restores stale history, requiring lease-protected force push instead.
  behindCommitsArePatchEquivalent?: boolean
  // Orca's own rebase started with this upstream tip in the branch, but the rewritten commits' text may differ.
  // Force Push is the next step; Create PR must not do it unasked.
  orcaRebasedUpstream?: boolean
  // True when a local commit shares a whitespace-insensitive patch-id with upstream without matching its exact diff; pull --rebase could drop it.
  hasPatchIdCollision?: boolean
  // Set only with a collision: pull.ff=only makes Pull refuse the twin merge.
  pullFastForwardOnly?: boolean
  // Set only with a collision: plain `git push` lands on this upstream (pushRemote/pushDefault resolved).
  pushesToUpstream?: boolean
  // Tip OIDs read for diverged branches so rebase markers and fast polls notice any tip movement.
  headOid?: string
  upstreamOid?: string
  // Upstream tip; set only when the branch was renamed after its push, so its upstream still has the old name.
  formerBranchTip?: string
}

export type GitBranchChangeStatus = 'modified' | 'added' | 'deleted' | 'renamed' | 'copied'

/** An abort refuses unless the paused run is still the one the user armed Abort against. */
export type GitAbortOperationRequest = { expectedRunIdentity?: string }

/** Prefix of the error an abort throws when the paused run changed after it was confirmed. */
export const OPERATION_RUN_CHANGED_ERROR = 'ORCA_OPERATION_RUN_CHANGED'
