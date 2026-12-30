import type { ExecutionHostId } from '../execution-host/execution-host'
import type {
  WorkspaceCleanupEvaluation,
  WorkspaceCleanupKeepCause,
  WorkspaceCleanupRuleReason,
  WorkspaceCleanupWaiting
} from './workspace-cleanup-evaluation'

// Workspaces no rule watches are not part of a run's receipt.
export const WORKSPACE_CLEANUP_UNWATCHED_CAUSES: ReadonlySet<WorkspaceCleanupKeepCause> = new Set([
  'not-removable',
  'project-off',
  'rules-off'
])

export const WORKSPACE_CLEANUP_REPORT_RUN_LIMIT = 20
// Matches T3 Code's report cap; a run over hundreds of workspaces must not bloat the sidecar.
export const WORKSPACE_CLEANUP_REPORT_ROW_LIMIT = 200

/** Who started a run. 'run-now' is an app's Run rules now; 'cli' is `orca` on the command line. */
export type WorkspaceCleanupRunTrigger = 'startup' | 'hourly' | 'settings' | 'run-now' | 'cli'

export type WorkspaceCleanupRunOutcome = 'removed' | 'archived' | 'kept' | 'failed'

export type WorkspaceCleanupWorkspaceRef = {
  worktreeId: string
  executionHostId?: ExecutionHostId
  repoId: string
  repoName: string
  displayName: string
  branch: string
  path: string
}

// Evidence the run already read, kept so a row can say which PR or which files; older runs lack it.
export const WORKSPACE_CLEANUP_ROW_IGNORED_FILE_LIMIT = 3

export type WorkspaceCleanupRowDetails = {
  /** The merged pull request that holds HEAD. */
  prNumber?: number
  /** Ignored files the main checkout lacks; `samplePaths` holds at most a few names. */
  ignoredFiles?: { count: number; samplePaths: string[]; complete: boolean }
  /** Member repositories in a multi-repo workspace blocking removal for this row's keep cause. */
  blockingRepos?: string[]
  /** Stray files or folders in a multi-repo workspace root outside its tracked checkouts. */
  extraRootFiles?: { count: number; samplePaths: string[]; complete: boolean }
}

export type WorkspaceCleanupRunRow = WorkspaceCleanupWorkspaceRef &
  WorkspaceCleanupRowDetails & {
    outcome: WorkspaceCleanupRunOutcome
    reason?: WorkspaceCleanupRuleReason
    keepCause?: WorkspaceCleanupKeepCause
    waiting?: WorkspaceCleanupWaiting
    /** Kept because the re-check right before removal found something new. */
    keptOnRecheck?: true
    /** The unmerged branch Git kept after the checkout was removed. */
    branchKept?: string
    /** Last measured checkout size; absent when Orca never measured it. */
    sizeBytes?: number
    /** Plain-words failure for 'failed' rows. */
    error?: string
  }

export type WorkspaceCleanupCodexReconciliationReason =
  | 'cli-unavailable'
  | 'cli-unsupported'
  | 'cli-failed'
  | 'cli-timeout'
  | 'state-db-unreadable'
  | 'invalid-thread-id'

export type WorkspaceCleanupCodexReconciliationSummary = {
  skipped: number
  failed: number
  reasons: Partial<Record<WorkspaceCleanupCodexReconciliationReason, number>>
}

export type WorkspaceCleanupRun = {
  id: string
  trigger: WorkspaceCleanupRunTrigger
  startedAt: number
  finishedAt: number
  counts: Record<WorkspaceCleanupRunOutcome, number>
  /** Sum of removed and archived rows' known sizes. */
  freedBytes: number
  /** Chat history of deleted workspaces this run deleted; absent when the setting was off or on older hosts. */
  chatHistory?: {
    deleted: number
    failed: number
    freedBytes: number
    codexReconciliation?: WorkspaceCleanupCodexReconciliationSummary
  }
  /** Removed, archived and failed rows, then kept ones, capped at WORKSPACE_CLEANUP_REPORT_ROW_LIMIT. */
  rows: WorkspaceCleanupRunRow[]
  /** Set when the run itself could not finish, in plain words. */
  error?: string
}

export type WorkspaceCleanupReport = {
  /** Newest first, at most WORKSPACE_CLEANUP_REPORT_RUN_LIMIT. */
  runs: WorkspaceCleanupRun[]
  running: boolean
  /** Null when no rule is on, so no scheduled run would do anything. */
  nextRunAt: number | null
}

export const WORKSPACE_CLEANUP_APPLY_TIMEOUT_MS = 10 * 60 * 1000

export type WorkspaceCleanupApplyResult =
  | { status: 'done'; deleted: number; freedBytes: number; kept: number; error?: string }
  | { status: 'not-saved' }

export type WorkspaceCleanupPreviewRow = WorkspaceCleanupWorkspaceRef &
  WorkspaceCleanupRowDetails & {
    evaluation: WorkspaceCleanupEvaluation
    sizeBytes?: number
    /** Shared folder group key when pinning this workspace also holds sibling preview rows. */
    folderKey?: string
  }

export type WorkspaceCleanupPreview = {
  evaluatedAt: number
  rows: WorkspaceCleanupPreviewRow[]
}

/** Emitted by the host that ran it; clients may toast. */
export type WorkspaceCleanupRunFinishedEvent = {
  type: 'workspaceCleanupRunFinished'
  run: Omit<WorkspaceCleanupRun, 'rows'>
}
