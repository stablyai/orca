import type { ExecutionHostId } from '../execution-host/execution-host'
import type { WorktreeCatalogVersion } from './catalog/catalog-version'
import type { AutomationExecutionTargetType } from '../automations/automation-definition'
import type { TaskSourceContext } from '../work-items/task-source-context'
import type { TuiAgent } from '../agent-launch/catalog/tui-agent'
import type { DiffComment, MobileDiffReviewState } from '../file-review/diff-comment-types'
import type { EphemeralVmCheckoutMode } from '../workspace-setup/orca-yaml-hook-types'
import type { BuiltInWorktreeVisibilitySourceId } from '../repository/repo-types'
import type { WorktreeIdentity } from './identity'
import type { WorktreeScanFailureKind } from './catalog/worktree-scan-failure'
import type { SmartTier } from '../sidebar-list/sorting/sort-stamps'
import type { TaskFolderMemberCheckout } from '../project/task-folder/task-folder-types'

export type WorkspaceAttachmentOrigin = {
  kind: 'observed'
  tabId: string
  paneKey?: string
  hostId?: ExecutionHostId
  label?: string
  agent?: string
  sessionId?: string
}

export type WorkspaceAttachment = {
  provider: 'github' | 'gitlab' | 'linear' | 'jira' | 'bitbucket' | 'azure-devops' | 'gitea'
  type: 'issue' | 'pr' | 'mr'
  number: number
  identifier?: string
  title?: string
  url?: string
  repoId?: string
  linearIdentifier?: string
  jiraIdentifier?: string
  linearWorkspaceId?: string
  linearOrganizationUrlKey?: string
  taskSourceContext?: TaskSourceContext
  origins?: WorkspaceAttachmentOrigin[]
}

export type WorkspaceLinkedItem = {
  provider: 'github' | 'gitlab' | 'linear' | 'jira'
  type: 'issue' | 'pr' | 'mr'
  number: number
  title: string
  url: string
  linearIdentifier?: string
  jiraIdentifier?: string
  repoId?: string
}

export type GitWorktreeInfo = {
  path: string
  head: string
  branch: string
  isBare: boolean
  isSparse?: boolean
  locked?: boolean
  lockReason?: string
  /** Git 2.36+ reports prunable registration; older Git needs a directory-existence probe. */
  prunable?: boolean
  prunableReason?: string
  /** Read from Git's records without touching its folder: this WSL distro (true: one Orca can't name) is not known to run. */
  uncheckedInWslDistro?: string | true
  /** Changes when a linked worktree is re-added at its path; absent when unread or from an older host. */
  checkoutId?: string
  /** Git lists the main checkout first; linked worktrees set false. */
  isMainWorktree: boolean
  /** Local delete failed after Git deregistration; list the leftover so Delete can retry. */
  removalError?: string
  removing?: true
  /** The owning host durably recorded this pending deletion. Older hosts omit it. */
  removalRecorded?: true
}

/** Read HEAD/branch without spawning Git to refresh background head moves without structural worktrees:changed fanout. */
export type WorktreeHeadIdentity = {
  worktreePath: string
  head: string
  /** Full ref (e.g. `refs/heads/main`), or null for a detached HEAD. */
  branch: string | null
}

/** `worktreePaths` names the only checkouts whose status the burst can have
 *  changed; absent means unattributed, so every listener must refresh. */
export type GitStatusMetadataChangedEvent = {
  repoId: string
  worktreePaths?: string[]
}

export type WorkspaceStatus = string

export type WorkspaceStatusDefinition = {
  id: WorkspaceStatus
  label: string
  color?: string
  icon?: string
}

export type Worktree = {
  id: string // `${repoId}::${path}`
  instanceId?: string
  /** Immutable host/instance identity. Optional while legacy rows migrate. */
  identity?: WorktreeIdentity
  repoId: string
  /** Durable project identity. Optional while legacy repo-only workspaces migrate. */
  projectId?: string
  /** Execution host that owns the workspace. Optional for pre-project-host metadata. */
  hostId?: ExecutionHostId
  /** Renderer projection of the paired runtime that transports operations to `hostId`. */
  runtimeOwnerEnvironmentId?: string
  /** Authenticated client that created this workspace. Missing means unknown legacy origin. */
  creatorProvenance?: WorkspaceCreatorProvenance
  /** Host-specific setup used to create/run this workspace. */
  projectHostSetupId?: string
  /** Checkout ownership for a recipe-provisioned main workspace. */
  ephemeralVmCheckoutMode?: EphemeralVmCheckoutMode
  displayName: string
  /** Projection of persisted display-name provenance. */
  displayNameMode?: 'fixed' | 'automatic'
  comment: string
  linkedIssue: number | null
  linkedPR: number | null
  /** GitHub PR hidden from branch discovery after an explicit unlink. */
  suppressedGitHubPR?: number | null
  linkedLinearIssue: string | null
  linkedLinearIssueWorkspaceId?: string | null
  linkedLinearIssueOrganizationUrlKey?: string | null
  // Separate provider slots preserve simultaneous multi-provider links and existing GitHub readers. Optional fields keep legacy records/fixtures compatible.
  linkedGitLabMR?: number | null
  linkedGitLabIssue?: number | null
  linkedBitbucketPR?: number | null
  linkedAzureDevOpsPR?: number | null
  linkedGiteaPR?: number | null
  linkedWorkItem?: WorkspaceLinkedItem | null
  /** All attachments; singular fields select the active review/task for older readers. */
  linkedItems?: WorkspaceAttachment[]
  linkedTaskSourceContext?: TaskSourceContext | null
  isArchived: boolean
  isUnread: boolean
  isPinned: boolean
  sortOrder: number
  /** User-authored sidebar ordering. Higher values render earlier in Manual sort. */
  manualOrder?: number
  /** Recent's key, stamped by the owning host on events (and still by the window). */
  lastActivityAt: number
  /** Smart's tier, stamped by the owning host on agent transitions; absent is Rest. */
  smartTier?: SmartTier
  /** When the workspace entered its tier. */
  smartAt?: number
  /** Owning host throttles terminal-input/phone-attach timestamps for cleanup and other last-active readers; never use as a sort key. */
  lastTerminalUseAt?: number
  /** Orca-created worktrees get a short Recent grace period against ambient PTY bumps. Discovered/legacy rows omit this timestamp. */
  createdAt?: number
  /** Seed a replacement terminal with the original agent after every visible surface has closed. */
  createdWithAgent?: TuiAgent
  /** Awaiting a first-agent-message branch/title rename. */
  pendingFirstAgentMessageRename?: boolean
  /** Last auto-rename generation failure for the badge; null/undefined covers unattempted, successful and benign skips. */
  firstAgentMessageRenameError?: string | null
  sparseDirectories?: string[]
  sparseBaseRef?: string
  /** Saved preset identity; clear when refresh reports the worktree is no longer sparse. */
  sparsePresetId?: string
  /** Intended create base for stale-base probes. Persisted metadata, not UI drift state. */
  baseRef?: string
  /** Remote/branch Orca should publish review commits to when it created this worktree. */
  pushTarget?: GitPushTarget
  /** Branch checked out when the review was linked; `pushTarget.localBranchName` wins over it. */
  reviewLinkBranch?: string
  /** Path-derived worktree ids this worktree had before folder renames. */
  priorWorktreeIds?: string[]
  workspaceStatus?: WorkspaceStatus
  /** Saved Claude account this workspace's sessions launch under, over its project's. */
  claudeAccountId?: string
  /** Saved Codex account this workspace's sessions launch under, over its project's. */
  codexAccountId?: string
  diffComments?: DiffComment[]
  mobileDiffReview?: MobileDiffReviewState
  automationProvenance?: AutomationWorkspaceProvenance
  cliProvenance?: CliWorkspaceProvenance
  /** Orchestration dispatch provenance stamped at create; survives re-parent and Move to Project. */
  orchestrationProvenance?: OrchestrationWorkspaceProvenance
  /** Owning bot stamped by the host at create or Hand to bot; missing means legacy/non-bot. */
  botOwner?: WorkspaceBotOwner
  /** Multi-repo TaskFolder root directory when created from a multi-member Project. */
  taskFolderId?: string
  taskFolderRoot?: string
  taskFolderMembers?: TaskFolderMemberCheckout[]
  /** This window has not listed the row yet: fit to show, not to judge a branch switch or start work from. */
  unverified?: true
} & GitWorktreeInfo

/** Only CLI-created workspaces carry this; missing means not CLI-created, including older rows. */
export type CliWorkspaceProvenance = {
  kind: 'created-by-cli'
  createdAt: number
  /** Calling Orca terminal, if any, distinguishes agent-issued creates from external-shell creates. */
  callerTerminalHandle?: string
  /** Agent requested via `--agent`, when one was passed. */
  startupAgent?: TuiAgent
}

/** Task provenance stamped when an orchestration worker dispatch creates a workspace. */
export type OrchestrationWorkspaceProvenance = {
  taskId: string
  orchestrationRunId?: string
}

export type WorkspaceCreatorProvenance =
  | { kind: 'host' }
  | { kind: 'paired-device'; deviceId: string }

/** Durable bot ownership stamped on the workspace record by its owning host. */
export type WorkspaceBotOwner = {
  installationId: string
  botId: string
  how: 'created' | 'handed-over'
  /** Set when explicitly created without a parent (`--no-parent` / `new-top-level`); lists under its project. */
  placement?: 'top-level'
  /** Set when the owning bot is deleted; hides it from live placement while keeping `how: 'created'` for cleanup. */
  released?: true
  /** Bot chat session that created or took over this workspace, so it groups under that chat without a Dispatch. */
  originChatSessionId?: string
}

export type AutomationWorkspaceProvenance = {
  kind: 'created-by-automation'
  automationId: string
  automationNameSnapshot: string
  automationRunId: string
  automationRunTitleSnapshot: string
  createdAt: number
  executionTargetType: AutomationExecutionTargetType
  executionTargetId: string
  projectId: string
  repoId?: string
  hostId?: ExecutionHostId
  /** Recorded by a host for another owner's run; the host's own run bookkeeping ignores it. */
  origin?: 'client'
}

export type AutomationWorkspaceProvenanceRequest = {
  automationId: string
  automationRunId: string
  dispatchToken: string
  createRequestId: string
}

export type GitPushLease = { upstreamName: string; upstreamOid: string }

export type GitPushTarget = {
  remoteName: string
  branchName: string
  remoteUrl?: string
  /** True when Orca added this remote while preparing a fork-PR worktree. */
  remoteCreated?: boolean
  /** Local branch that owns this push target; guards untargeted remote operations after external checkouts. */
  localBranchName?: string
  /** The checked-out branch was renamed from `branchName`, whose remote tip was this; never stored, and the host verifies it before use. */
  formerBranchTip?: string
}

export type GitHubPrStartPoint = {
  baseBranch: string
  /** Review target branch to use for Source Control compare after creating from a PR head SHA. */
  compareBaseRef?: string
  pushTarget?: GitPushTarget
  /** Verified PR head commit. Present when checkout can be tied to a stable SHA. */
  headSha?: string
  /** Exact local branch name to create/reuse when the PR head is a safe same-repo branch. */
  branchNameOverride?: string
  /** Fork PRs: false when "Allow edits from maintainers" is off; a push to the fork may be rejected. */
  maintainerCanModify?: boolean
}

export type GitLabMrStartPoint = {
  baseBranch: string
  compareBaseRef?: string
  pushTarget?: GitPushTarget
  /** Exact local branch name to create/reuse: the MR source branch. */
  branchNameOverride?: string
}

export type WorktreeOwnership = 'orca-managed' | 'external' | 'unknown-legacy' | 'agent-scratch'

type DetectedWorktreeListSource = 'git' | 'metadata-fallback' | 'session-fallback'

export type DetectedWorktree = Worktree & {
  ownership: WorktreeOwnership
  selectedCheckout: boolean
  visible: boolean
  /** Optional additive source identity; older hosts omit it. */
  visibilitySource?:
    | { kind: 'built-in'; id: BuiltInWorktreeVisibilitySourceId }
    | { kind: 'custom'; id: string }
}

export type DetectedWorktreeListResult = {
  repoId: string
  /** Kind served by the host. Folder catalogs cover only sessions rooted in that folder. */
  repoKind?: 'git' | 'folder'
  authoritative: boolean
  source: DetectedWorktreeListSource
  worktrees: DetectedWorktree[]
  /** Why a non-authoritative listing could not be scanned; additive, older hosts omit it. */
  unavailableReason?: string
  /** Structured cause captured by the execution host when a scan fails. */
  failureKind?: WorktreeScanFailureKind
  /** Which catalog this listing describes; additive, older hosts omit it. */
  catalogVersion?: WorktreeCatalogVersion
  /** The producer's workspaceMetadata position when this listing read metadata; additive, older hosts omit it. */
  workspaceMetadata?: { epoch: string; seq: number }
  /** The repo's WSL distro is stopped or unverifiable, so rows are stored ones; additive, older hosts omit it. */
  wslDistroStopped?: { distro: string; state: 'stopped' | 'unverifiable' }
  /** Workspaces the user removed from this repo: their absence is a removal, any other's may pass. */
  removedInOrca?: string[]
  /** Archived without a checkout: they keep their unsaved texts until they are restored. */
  archivedInOrca?: string[]
  /** Not listed, but not proven removed either: what is saved for them stays. */
  keptWorktreeIds?: string[]
  /** Window only: which host's listing named each kept one, since hosts can share a repo id. */
  keptWorktreeIdsByHost?: Partial<Record<ExecutionHostId, string[]>>
}
