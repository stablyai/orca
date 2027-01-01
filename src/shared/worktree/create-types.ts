import type { StaleWorktreeBase } from './base-refs/stale-worktree-base'
import type { WorktreeCatalogVersion } from './catalog/catalog-version'
import type { ExecutionHostId } from '../execution-host/execution-host'
import type { ArchiveHookOverride, ArchiveHookSkipped } from './removal/archive-hook-removal-gate'
import type { WorkspaceSource } from '../workspace/creation/workspace-source'
import type { TaskSourceContext } from '../work-items/task-source-context'
import type { WorkspaceKey } from '../workspace/identity/workspace-scope'
import type { TuiAgent } from '../agent-launch/catalog/tui-agent'
import type {
  GitPushTarget,
  GitWorktreeInfo,
  WorkspaceLinkedItem,
  WorkspaceAttachment,
  WorkspaceStatus,
  Worktree
} from './types'
import type {
  CrossStoreParentRef,
  CrossStoreWorkspaceLineage,
  WorkspaceLineage,
  WorktreeLineage,
  WorktreeLineageWarning
} from './lineage-types'
import type {
  PerforceCopyCreateSummary,
  WorkspaceCopyStreamChoice
} from '../perforce/workspace-copy/workspace-copy-types'
import type {
  WorktreeDefaultTabsLaunch,
  WorktreeSetupLaunch,
  WorktreeStartupLaunch
} from './creation/launch-types'
import type {
  PreparedCheckoutMissReason,
  PreparedCheckoutOrigin,
  PreparedCheckoutReset,
  WorktreeCreateExecutionHost
} from './creation/create-timing-vocabulary'
import type {
  LocalBaseRefRefreshResult,
  LocalBaseRefUpdateSuggestion,
  WorktreeBaseStatusEvent
} from './base-refs/base-ref-drift-types'

export type SetupDecision = 'inherit' | 'run' | 'skip'

/** The created worktree's shared setup commands, when they differ from what the client approved. */
export type SetupTrustMismatch = { contentHash: string; scriptContent: string }

/** Run a created worktree's setup and default-tab commands the user approved after its create skipped them. */
export type RunApprovedWorktreeSetupArgs = { worktreeId: string; approvedSetupHash: string }

export type RunApprovedWorktreeSetupResult =
  // `unsupported`: the client's host predates the operation.
  | { status: 'started' | 'not_configured' | 'unsupported' }
  // The content changed again since the prompt; nothing ran.
  | { status: 'mismatch'; setupTrustMismatch: SetupTrustMismatch }

/** Run a created worktree's Setup on this machine and settle when it ends, before its chat opens. */
export type RunSetupBeforeChatArgs = {
  worktreeId: string
  worktreePath: string
  setup: WorktreeSetupLaunch
  defaultTabs?: WorktreeDefaultTabsLaunch
}

export type WorktreeCreateTimingPhase = {
  phase: string
  startedAtMs: number
  durationMs: number
}

/** Prepared-checkout claim/reset evidence; hits also retain origin, build duration and idle age. */
export type PreparedCheckoutOutcome =
  | {
      status: 'hit'
      reset: PreparedCheckoutReset
      origin: PreparedCheckoutOrigin
      buildMs: number
      idleMs: number
    }
  | { status: 'miss'; reason: PreparedCheckoutMissReason }

export type WorktreeCreateTiming = {
  totalDurationMs: number
  phases: WorktreeCreateTimingPhase[]
  preparedCheckout?: PreparedCheckoutOutcome
  executionHost?: WorktreeCreateExecutionHost
  /** Worktrees Git listed after the create, main checkout included; absent when the listing failed. */
  worktreeCount?: number
}

export type CreateSparseCheckoutRequest = {
  directories: string[]
  /** Retain preset identity only for an unedited saved directory list; persisted to WorktreeMeta for display. */
  presetId?: string
}

/** A user-saved per-repo sparse directory list reused by the create composer. */
export type SparsePreset = {
  id: string
  repoId: string
  name: string
  directories: string[]
  createdAt: number
  updatedAt: number
}

export type CreateWorktreeArgs = {
  repoId: string
  name: string
  /** Retire only generator-chosen names. User-typed pool names remain reusable; omitted callers retain legacy behavior. */
  nameWasGenerated?: boolean
  /** Readable label stored separately from the git-safe branch/path seed, e.g. a linked artifact’s title. */
  displayName?: string
  /** Distinguishes user labels from generated artifact titles at creation time. */
  displayNameKind?: 'generated' | 'user'
  baseBranch?: string
  /** Optional per-member base branch overrides for multi-repo TaskFolders, keyed by ProjectMember.id. */
  memberBaseBranches?: Record<string, string>
  selectedGitMemberIds?: string[]
  /** Source Control compare target when it differs from the checkout start point. */
  compareBaseRef?: string
  /** Existing local branches may contain slashes that the filesystem-safe worktree name cannot. */
  branchNameOverride?: string
  /** V1 open-existing retains legacy tip/collision policy; V2 pins explicit reuse regardless of remote divergence.
   * create-exact makes only the unsuffixed new branch, or refuses before creating anything. */
  branchIntent?: 'open-existing' | 'open-existing-v2' | 'create-new' | 'create-exact'
  setupDecision?: SetupDecision
  /** SHA-256 of the setup trust content the user approved; hosts run shared setup only if the created worktree's matches. Older clients omit it. */
  approvedSetupHash?: string
  /** Earlier approvals for the repo that also match; see ApprovedSetupHashes. */
  approvedSetupHashes?: string[]
  /** Desktop IPC only. An anchor approval never covers a linked checkout. */
  companionSetupApprovals?: { repoId: string; sourcePath: string; hashes: string[] | 'all' }[]
  /** Per-create choice; omitted callers use the execution host's saved default. */
  setupOnly?: boolean
  sparseCheckout?: CreateSparseCheckoutRequest
  linkedIssue?: number
  linkedPR?: number
  linkedLinearIssue?: string
  linkedLinearIssueWorkspaceId?: string | null
  linkedLinearIssueOrganizationUrlKey?: string | null
  linkedGitLabIssue?: number
  linkedGitLabMR?: number
  linkedBitbucketPR?: number | null
  linkedAzureDevOpsPR?: number | null
  linkedGiteaPR?: number | null
  linkedWorkItem?: WorkspaceLinkedItem | null
  linkedItems?: WorkspaceAttachment[]
  linkedTaskSourceContext?: TaskSourceContext | null
  pushTarget?: GitPushTarget
  workspaceStatus?: WorkspaceStatus
  manualOrder?: number
  /** Parent workspace for in-app creates launched from a folder workspace. */
  parentWorkspace?: WorkspaceKey
  /** The workspace note; a task id in it names the parent the same way it does for a CLI create. */
  comment?: string
  /** A parent in another Orca store, named by that store's verified installationId (buildCrossStoreParentRef). */
  crossStoreParent?: CrossStoreParentRef
  /** Folder projects in a Perforce stream workspace: make the workspace a Perforce copy
   *  (`<root>.wt/<name>` with its own client) instead of sharing the project folder. */
  perforceCopy?: { stream?: WorkspaceCopyStreamChoice }
  /** Agent selected in the create surface. Omitted for blank-shell creates. */
  createdWithAgent?: TuiAgent
  /** Await a first-agent-message branch/title rename for this generated branch. */
  pendingFirstAgentMessageRename?: boolean
  /** Creation-surface telemetry. Unknown surfaces emit "unknown" to expose coverage gaps; older callers may omit it and default at IPC. */
  telemetrySource?: WorkspaceSource
  /** Optionally spawn the first terminal as soon as registration finishes. */
  startup?: WorktreeStartupLaunch
  /** Correlate concurrent background creates with renderer progress; synchronous callers may omit it. */
  creationId?: string
  /** A paired host answers a Retry under the same key with the workspace whose reply was lost. */
  clientMutationId?: string
}

export type WorktreeCheckoutProgress = {
  percent: number
  completed: number
  total: number
}

/** Progress payload: checkout accompanies creating; null means Git finished writing files. */
export type CreateWorktreeProgressEvent = {
  creationId?: string
  phase: 'fetching' | 'creating'
  checkout?: WorktreeCheckoutProgress | null
  /** A step within the phase, shown instead of the phase label (Perforce copies report several). */
  detail?: string
  /** Local creates name the checkout before Git publishes it. */
  worktreeId?: string
}

export type AdoptProvisionedRootArgs = CreateWorktreeArgs & {
  runtimeId: string
  executionHostId: ExecutionHostId
  expectedPath: string
  expectedRefHead?: string
}

export type CreateWorktreeResult = {
  /** The catalog this create produced; additive, older hosts omit it. */
  catalogVersion?: WorktreeCatalogVersion
  /** Window key owning the created workspace; lets non-owner creators skip local activation. */
  ownerWindowKey?: string
  worktree: Worktree & {
    parentWorktreeId?: string | null
    childWorktreeIds?: string[]
    lineage?: WorktreeLineage | null
    workspaceLineage?: WorkspaceLineage | null
    git?: GitWorktreeInfo
  }
  lineage?: WorktreeLineage | null
  workspaceLineage?: WorkspaceLineage | null
  /** A parent in another Orca store; older hosts never write one. */
  crossStoreLineage?: CrossStoreWorkspaceLineage | null
  warnings?: WorktreeLineageWarning[]
  /** Set when the workspace was made as a Perforce copy; additive, older hosts omit it. */
  perforceCopy?: PerforceCopyCreateSummary
  setup?: WorktreeSetupLaunch
  setupReceipt?: {
    requested: 'run' | 'skip' | 'inherit'
    hookFound: boolean
    startupPolicy: 'start-immediately' | 'wait-for-setup'
    state: 'running' | 'skipped' | 'not_configured' | 'spawn_failed'
    terminalHandle?: string
    /** True when unapproved shared setup or default-tab commands were skipped for lack of host trust. */
    unapprovedSharedSetupSkipped?: true
  }
  defaultTabs?: WorktreeDefaultTabsLaunch
  /** Setup and default-tab commands were skipped because the created branch's differ from the approved ones. */
  setupTrustMismatch?: SetupTrustMismatch
  warning?: string
  /** Its message is also in `warning`; older hosts send only that. */
  staleBase?: StaleWorktreeBase
  baseFallback?: WorktreeCreateBaseFallback
  initialBaseStatus?: WorktreeBaseStatusEvent
  localBaseRefRefresh?: LocalBaseRefRefreshResult
  localBaseRefUpdateSuggestion?: LocalBaseRefUpdateSuggestion
  startupTerminal?: {
    spawned: boolean
    handle?: string
    tabId?: string
    paneKey?: string | null
    ptyId?: string | null
    surface?: 'visible' | 'background'
  }
  timing?: WorktreeCreateTiming
}

export type WorktreeCreateBaseFallback = {
  requestedRef: string
  localRef: string
}

export type PreservedWorktreeBranch = {
  cleanupId?: string
  branchName: string
  head?: string
  /** 'detached-commits': Orca created this branch to hold a detached checkout's unpushed commits;
   *  'protected': report the branch without offering a forced delete or attaching a fallback commit.
   *  'unverified': the default check failed. Allow a manual retry only. */
  reason?: 'detached-commits' | 'protected' | 'unverified'
}

export type WorktreeBranchDeleteOutcome =
  | 'deleted'
  | 'skipped'
  | 'preserved'
  | 'checked-out'
  | 'not-found'
  | 'detached'

export type WorktreeBranchRecovery = {
  branchName: string
  head: string
  status: 'restored' | 'missing' | 'unconfirmed'
}

export type RemoveWorktreeResult = {
  /** The catalog this removal produced; additive, older hosts omit it. */
  catalogVersion?: WorktreeCatalogVersion
  /** Whether Orca deleted the worktree's local branch. Additive, older hosts and unsettled removals omit it. */
  branchDeleted?: boolean
  /** Why the local branch was deleted or kept. Additive, older hosts and unsettled removals omit it. */
  branchDeleteOutcome?: WorktreeBranchDeleteOutcome
  /** The deleted tip after Git attempted to restore it. Never a force-delete target. */
  branchRecovery?: WorktreeBranchRecovery
  preservedBranch?: PreservedWorktreeBranch
  /** Only hosts that enforce a runtime-qualified branch selector return this. */
  preservedBranchRuntimeId?: string
  /** The host saved no fork remote to prune on retry. Older hosts omit this. */
  preservedBranchRefOnly?: true
  nestedPreservedBranches?: (PreservedWorktreeBranch & { worktreeId: string })[]
  nestedBranchRecoveries?: (WorktreeBranchRecovery & { worktreeId: string })[]
  /** Present only when an explicit waiver allowed removal despite an archive-hook failure (#19334). */
  archiveHookOverride?: ArchiveHookOverride
  /** Present when a configured archive script ran and succeeded before deletion. */
  archiveHookRan?: true
  /** Present when the repo has an archive hook that was not attempted before deletion finished. */
  archiveHookSkipped?: ArchiveHookSkipped
  /** Non-fatal host warning returned on removal. */
  warning?: string
  /** The detached HEAD whose unpushed commits Orca could not save on a branch; `warning` holds the
   *  recovery command. Additive, older hosts omit it. */
  unsavedDetachedHead?: string
  /** Legacy clients receive acceptance before deletion finishes; capable clients wait for completion. */
  removing?: true
  /** Git lists a registration at the vacated path (or one could not be ruled out), so host purge was skipped. */
  replacementCheckoutAtPath?: true
  /** Only with `replacementCheckoutAtPath`: Git could not be checked, so nothing is known about the path. */
  replacementCheckoutUnconfirmed?: true
}

export type KeptForCheckoutAtPath = {
  replacementCheckoutAtPath: true
  replacementCheckoutUnconfirmed?: true
}

/** Forward a kept outcome: the qualifier is rebuilt as a literal only alongside the gate. */
export function keptForCheckoutAtPath(
  result: Pick<RemoveWorktreeResult, 'replacementCheckoutUnconfirmed'>
): KeptForCheckoutAtPath {
  return result.replacementCheckoutUnconfirmed === true
    ? { replacementCheckoutAtPath: true, replacementCheckoutUnconfirmed: true }
    : { replacementCheckoutAtPath: true }
}

/** Kept-path certainty. 'listed' is a compatibility category only, never proof that a new checkout exists. */
export function keptCheckoutCertainty(
  result: Pick<RemoveWorktreeResult, 'replacementCheckoutAtPath' | 'replacementCheckoutUnconfirmed'>
): 'none' | 'unconfirmed' | 'listed' {
  if (result.replacementCheckoutAtPath !== true) {
    return 'none'
  }
  return result.replacementCheckoutUnconfirmed === true ? 'unconfirmed' : 'listed'
}

export type ForceDeleteWorktreeBranchResult = {
  deleted: true
}

/** Electron strips error data. A caller that understands recovery can request the refusal as a reply. */
export type ForceDeleteWorktreeBranchReply =
  | ForceDeleteWorktreeBranchResult
  | { branchRecovery: WorktreeBranchRecovery['status']; message: string }
