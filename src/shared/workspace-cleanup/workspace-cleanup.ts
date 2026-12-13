import type { ExecutionHostId } from '../execution-host/execution-host'
import type {
  HostedReviewInfo,
  HostedReviewProvider
} from '../source-control/hosted-review/hosted-review-contracts'
import { getWorkspaceCleanupCandidateHostId } from './workspace-cleanup-host-identity'
import type { WorktreeAtRiskLocalFiles } from '../worktree/removal/at-risk-local-files'
import type { AutomationWorkspaceProvenance } from '../worktree/types'
import {
  isFinalAutomationRunStatus,
  type AutomationRun
} from '../automations/history/automation-run'

export const WORKSPACE_CLEANUP_CLASSIFIER_VERSION = 2
export const WORKSPACE_CLEANUP_ARCHIVED_IDLE_MS = 7 * 24 * 60 * 60 * 1000
export const WORKSPACE_CLEANUP_IDLE_MS = 30 * 24 * 60 * 60 * 1000

export type WorkspaceCleanupReason =
  | 'archived'
  | 'inactive'
  | 'merged'
  | 'unchanged'
  | 'automation-run'
  | 'orchestration-worker'
  | 'bot-workspace'

/** Canonical identity can hold a workspace even when no current provider state is available. */
export type WorkspaceCleanupHostedReviewEvidence = {
  provider: 'gitea'
  repoId: string
  repoPath: string
  number: number
  url: string
  /** Conflicting known/provider identities keep the row while retaining the known URL for holds. */
  identityUnverified?: true
  /** Present only for this pass's own provider read; cached fallback supplies identity alone. */
  state?: HostedReviewInfo['state']
  headSha?: HostedReviewInfo['headSha']
}

/** What HEAD holds beyond the workspace's base ref (worktree base, else project base, else repo default). */
export type WorkspaceCleanupMergeEvidence = {
  /** Review identity used by bot-item holds, independently of whether the review proves a merge. */
  hostedReview?: WorkspaceCleanupHostedReviewEvidence
  /** Merged review for the branch; `containsHead` when HEAD is its head or the provider confirmed it. */
  mergedReview?: {
    number: number
    provider: Exclude<HostedReviewProvider, 'unsupported'>
    containsHead: boolean
    /** Exact commit OID verified against the merged review when `containsHead` is true. */
    headOid?: string
  }
  /** Closed (unmerged) review for the branch; used for dedicated bot cleanup when HEAD is pushed. */
  closedReview?: {
    number: number
    provider: Exclude<HostedReviewProvider, 'unsupported'>
  }
  /** Every change on HEAD is in the base: an ancestor, or Git proved a squash or rebase landed it. */
  headInDefaultBranch: boolean
  /** Commits on HEAD the base ref cannot reach. */
  aheadOfDefault: number
  /** Set only for a released orchestration worker's workspace: every change on HEAD is in its coordinator's branch. */
  headInCoordinatorBranch?: boolean
}

export type WorkspaceCleanupInactivityInput = {
  isArchived: boolean
  lastActivityAt: number
}

export type WorkspaceCleanupBlocker =
  | 'main-worktree'
  | 'folder-repo'
  | 'pinned'
  | 'active-workspace'
  | 'running-terminal'
  | 'terminal-liveness-unknown'
  | 'dirty-editor-buffer'
  | 'recent-visible-context'
  | 'live-agent'
  | 'bot-work-active'
  | 'bot-workspace-shared'
  | 'bot-storage-unverified'
  | 'open-pr'
  | 'ssh-disconnected'
  | 'git-status-error'
  | 'dirty-files'
  | 'ignored-files'
  | 'unpushed-commits'
  | 'unknown-base'
  | 'dismissed'

export type WorkspaceCleanupDismissal = {
  worktreeId: string
  dismissedAt: number
  fingerprint: string
  classifierVersion: number
  // Host-qualify repeating repoId::path identities; old dismissals retain their legacy id-only match (STA-4343).
  executionHostId?: ExecutionHostId
}

export type WorkspaceCleanupUIState = {
  dismissals: Record<string, WorkspaceCleanupDismissal>
}

export type WorkspaceCleanupCandidate = {
  worktreeId: string
  repoId: string
  repoName: string
  connectionId: string | null
  executionHostId?: ExecutionHostId
  displayName: string
  branch: string
  path: string
  reasons: WorkspaceCleanupReason[]
  blockers: WorkspaceCleanupBlocker[]
  lastActivityAt: number
  createdAt?: number
  localContext: {
    terminalTabCount: number
    cleanEditorTabCount: number
    browserTabCount: number
    diffCommentCount: number
    newestDiffCommentAt: number | null
    finishedAgentCount?: number | null
    /** Accepted from older hosts, never used as finished-agent evidence. */
    retainedDoneAgentCount?: number
  }
  git: {
    clean: boolean | null
    upstreamAhead: number | null
    upstreamBehind: number | null
    checkedAt: number | null
    /** Changed/untracked entries in `git status`; absent from older hosts. */
    dirtyFileCount?: number | null
    /** Absent when Git was not read or the base ref could not be resolved. */
    merge?: WorkspaceCleanupMergeEvidence
    /** Absent from older hosts, which never checked ignored files. */
    atRiskLocalFiles?: WorktreeAtRiskLocalFiles | null
    /** Verified absent unlocked prunable checkout directory on the owning host; absent from older hosts. */
    missingCheckout?: boolean
  }
  fingerprint: string
}

export type WorkspaceCleanupScanArgs = {
  worktreeId?: string
  /** Non-destructive evidence refresh; bounded so one renderer cannot enqueue an unbounded scan. */
  worktreeIds?: string[]
  skipGitWorktreeIds?: string[]
  scanId?: string
  // Old clients retain suggestion-only broad scans; full-list clients explicitly opt into every row.
  includeAllWorkspaces?: boolean
  /** Re-stat activity for targeted rows; removal preflight needs fresh, batched evidence scans do not. */
  refreshActivity?: boolean
}

export const WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT = 500

export type WorkspaceCleanupSnapshotPruneBatchArgs = {
  batchId: string
}

export type WorkspaceCleanupSnapshotPruneRecordArgs = WorkspaceCleanupSnapshotPruneBatchArgs & {
  worktreeId: string
  executionHostId?: ExecutionHostId
}

export type WorkspaceCleanupScanError = {
  repoId: string
  repoName: string
  message: string
  /** Optional for compatibility with older hosts that did not qualify scan errors. */
  executionHostId?: ExecutionHostId
}

export type WorkspaceCleanupScanResult = {
  scannedAt: number
  candidates: WorkspaceCleanupCandidate[]
  errors: WorkspaceCleanupScanError[]
}

export type WorkspaceCleanupScanProgress = WorkspaceCleanupScanResult & {
  scanId: string
  scannedWorktreeCount: number
  totalWorktreeCount: number
  candidateMode?: 'append' | 'snapshot'
}

/** One-shot consent to remove a workspace whose git status could not be read. */
export type WorkspaceCleanupUnverifiedRemovalConsent = {
  /** Host-qualified candidate identity, never a bare worktree id. */
  identity: string
  /** Minted for one removal call and released when that call settles. */
  attemptId: string
}

export type WorkspaceCleanupDismissArgs = {
  dismissals: WorkspaceCleanupDismissal[]
  /** Removed worktrees' persisted dismissals are dead weight; prune them. */
  removedWorktreeIds?: string[]
  /** Exact dismissal keys to drop (Stop ignoring / Undo); host-qualified, so other hosts' rows stay ignored. */
  restoredDismissalKeys?: string[]
}

const WORKSPACE_CLEANUP_QUEUE_BLOCKERS: ReadonlySet<WorkspaceCleanupBlocker> = new Set([
  'main-worktree',
  'folder-repo',
  'ssh-disconnected'
])

export const WORKSPACE_CLEANUP_FORCE_REMOVE_BLOCKERS: ReadonlySet<WorkspaceCleanupBlocker> =
  new Set(['dirty-files', 'unpushed-commits', 'unknown-base'])

// Active deletion uses sidebar-style focus handoff; live agents require stop confirmation at deletion, so neither blocks bulk selection (STA-4686).
// Bot-held rows stay individually removable, but bulk "Select all" never sweeps active, shared, or unverified bot workspaces.
export const WORKSPACE_CLEANUP_BULK_SELECT_EXCLUSIONS: ReadonlySet<WorkspaceCleanupBlocker> =
  new Set(['dismissed', 'bot-work-active', 'bot-workspace-shared', 'bot-storage-unverified'])

export function canQueueWorkspaceCleanupCandidate(
  candidate: Pick<WorkspaceCleanupCandidate, 'blockers'>
): boolean {
  return !candidate.blockers.some((blocker) => WORKSPACE_CLEANUP_QUEUE_BLOCKERS.has(blocker))
}

export function shouldForceWorkspaceCleanupRemoval(
  candidate: Pick<WorkspaceCleanupCandidate, 'blockers' | 'git'>
): boolean {
  return (
    candidate.git.clean !== true ||
    candidate.git.checkedAt === null ||
    candidate.blockers.some((blocker) => WORKSPACE_CLEANUP_FORCE_REMOVE_BLOCKERS.has(blocker))
  )
}

/** Rows the user must review before removal; ignored files never make git refuse, so they need no force. */
export function needsWorkspaceCleanupRemovalApproval(
  candidate: Pick<WorkspaceCleanupCandidate, 'blockers' | 'git'>
): boolean {
  return (
    shouldForceWorkspaceCleanupRemoval(candidate) ||
    candidate.blockers.includes('ignored-files') ||
    candidate.blockers.includes('dirty-editor-buffer')
  )
}

export function createWorkspaceCleanupFingerprint(args: {
  branch: string
  head: string
  gitClean: boolean | null
  lastActivityAt: number
  classifierVersion?: number
}): string {
  const version = args.classifierVersion ?? WORKSPACE_CLEANUP_CLASSIFIER_VERSION
  const lastActivityBucket = Math.floor((args.lastActivityAt || 0) / (24 * 60 * 60 * 1000))
  return [
    version,
    args.branch,
    args.head,
    args.gitClean === null ? 'unknown' : args.gitClean ? 'clean' : 'dirty',
    lastActivityBucket
  ].join('|')
}

export function getWorkspaceCleanupInactivityReasons(
  workspace: WorkspaceCleanupInactivityInput,
  scannedAt: number
): WorkspaceCleanupReason[] {
  const reasons: WorkspaceCleanupReason[] = []
  if (
    workspace.isArchived &&
    scannedAt - workspace.lastActivityAt >= WORKSPACE_CLEANUP_ARCHIVED_IDLE_MS
  ) {
    reasons.push('archived')
  }
  if (scannedAt - workspace.lastActivityAt >= WORKSPACE_CLEANUP_IDLE_MS) {
    reasons.push('inactive')
  }
  return reasons
}

/** HEAD's commits already live in the base, a merged review or the coordinator's branch, so removing it loses no commits. */
export function isWorkspaceCleanupHeadLanded(
  merge: WorkspaceCleanupMergeEvidence | undefined
): boolean {
  return (
    merge !== undefined &&
    (merge.headInDefaultBranch ||
      merge.mergedReview?.containsHead === true ||
      merge.headInCoordinatorBranch === true)
  )
}

/** A workspace a worker start created, whose worker was released, and whose commits already landed or live on a remote. */
export function getWorkspaceCleanupOrchestrationWorkerReasons(
  releasedWorker: boolean,
  merge: WorkspaceCleanupMergeEvidence | undefined,
  headOnRemote = false
): WorkspaceCleanupReason[] {
  return releasedWorker && (isWorkspaceCleanupHeadLanded(merge) || headOnRemote)
    ? ['orchestration-worker']
    : []
}

export function getWorkspaceCleanupMergeReasons(
  merge: WorkspaceCleanupMergeEvidence | undefined
): WorkspaceCleanupReason[] {
  if (!merge) {
    return []
  }
  // A Git-proved squash or rebase is a merge even when no review was cached for the branch.
  const merged =
    merge.mergedReview?.containsHead === true ||
    (merge.headInDefaultBranch && (merge.aheadOfDefault > 0 || merge.mergedReview !== undefined))
  if (merged) {
    return ['merged']
  }
  return merge.aheadOfDefault === 0 ? ['unchanged'] : []
}

export type WorkspaceCleanupAutomationRunLookup = (
  runId: string
) => Pick<AutomationRun, 'status' | 'terminalPtyId'> | undefined

/** The run that created this workspace is over and its automation no longer holds the run's terminal. */
export function getWorkspaceCleanupAutomationRunReasons(
  provenance: AutomationWorkspaceProvenance | undefined,
  findRun: WorkspaceCleanupAutomationRunLookup
): WorkspaceCleanupReason[] {
  // A client-origin label names another owner's run, which this host cannot see finish.
  if (!provenance || provenance.origin === 'client') {
    return []
  }
  const run = findRun(provenance.automationRunId)
  return run && isFinalAutomationRunStatus(run.status) && !run.terminalPtyId
    ? ['automation-run']
    : []
}

/** Newest activity stamp Orca itself persisted; 0 when it never observed the workspace. */
export function getPersistedWorkspaceCleanupActivityAt(workspace: {
  createdAt?: number
  lastActivityAt: number
  lastTerminalUseAt?: number
}): number {
  const lastActivityAt = Number.isFinite(workspace.lastActivityAt) ? workspace.lastActivityAt : 0
  const createdAt = Number.isFinite(workspace.createdAt) ? (workspace.createdAt ?? 0) : 0
  // Written only by a sidebar-inputs host; absent on every other build.
  const terminalUseAt = Number.isFinite(workspace.lastTerminalUseAt)
    ? (workspace.lastTerminalUseAt ?? 0)
    : 0
  return Math.max(lastActivityAt, createdAt, terminalUseAt)
}

export function isWorkspaceOldForCleanup(
  workspace: WorkspaceCleanupInactivityInput,
  scannedAt: number
): boolean {
  return getWorkspaceCleanupInactivityReasons(workspace, scannedAt).length > 0
}

export function shouldHideWorkspaceCleanupCandidate(
  candidate: Pick<
    WorkspaceCleanupCandidate,
    'worktreeId' | 'fingerprint' | 'connectionId' | 'executionHostId'
  >,
  dismissal: WorkspaceCleanupDismissal | undefined
): boolean {
  return (
    dismissal?.worktreeId === candidate.worktreeId &&
    dismissal.fingerprint === candidate.fingerprint &&
    dismissal.classifierVersion === WORKSPACE_CLEANUP_CLASSIFIER_VERSION &&
    // New dismissals hide only their host’s row; legacy unqualified ones retain fingerprint-only matching.
    (dismissal.executionHostId === undefined ||
      dismissal.executionHostId === getWorkspaceCleanupCandidateHostId(candidate))
  )
}
