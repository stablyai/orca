import type { OrcadStayedTabNotTaken } from '../orcad-migration/orcad-stayed-tabs-import'
import type { ExecutionHostId } from '../execution-host/execution-host'
import type { TaskSourceContext } from '../work-items/task-source-context'
import type { EphemeralVmCheckoutMode } from '../workspace-setup/orca-yaml-hook-types'
import type {
  AutomationWorkspaceProvenance,
  CliWorkspaceProvenance,
  GitPushTarget,
  OrchestrationWorkspaceProvenance,
  WorkspaceBotOwner,
  WorkspaceCreatorProvenance,
  WorkspaceLinkedItem,
  WorkspaceAttachment,
  WorkspaceStatus
} from './types'
import type { TuiAgent } from '../agent-launch/catalog/tui-agent'
import type { OrcaWorkspaceLayout } from './paths/orca-workspace-layout'
import type { DiffComment, MobileDiffReviewState } from '../file-review/diff-comment-types'
import type { SmartTier } from '../sidebar-list/sorting/sort-stamps'
import type { ExternalConversationLink } from '../connectors/external-conversation-link'
import type { TaskFolderMemberCheckout } from '../project/task-folder/task-folder-types'

export type ArchivedCheckout = {
  branch: string
  archivedAt: number
  /** isArchived before the archive, so a refused archive puts it back. */
  wasArchived?: boolean
  /** After an unconfirmed archive, resume only a checkout this restore created. */
  restoreGuard?: 'vacant' | { root: string; gitdir: string }
}

export type WorktreeMeta = {
  /** Immutable per-workspace-instance ID used to reject stale lineage after path reuse. */
  instanceId?: string
  /** See Worktree.projectId. Persisted for project-first workspace ownership. */
  projectId?: string
  /** See Worktree.hostId. Persisted for project-first workspace ownership. */
  hostId?: ExecutionHostId
  /** See Worktree.projectHostSetupId. Persisted for project-first workspace ownership. */
  projectHostSetupId?: string
  /** Owning multi-repo TaskFolder workspace ID; prevents duplicate per-repo rows & false pruning. */
  taskFolderId?: string
  /** Member ID inside the owning TaskFolder workspace. */
  taskFolderMemberId?: string
  /** Multi-repo TaskFolder root directory (parent of sibling member checkouts) used as terminal/agent CWD. */
  taskFolderRoot?: string
  /** Materialized member checkouts inside taskFolderRoot. */
  taskFolderMembers?: TaskFolderMemberCheckout[]
  /** See Worktree.ephemeralVmCheckoutMode. */
  ephemeralVmCheckoutMode?: EphemeralVmCheckoutMode
  /** See Worktree.creatorProvenance. */
  creatorProvenance?: WorkspaceCreatorProvenance
  displayName: string
  /** True when a user-authored label must survive branch changes. */
  displayNameIsPinned?: boolean
  comment: string
  linkedIssue: number | null
  linkedPR: number | null
  /** GitHub PR hidden from branch discovery after an explicit unlink. */
  suppressedGitHubPR?: number | null
  linkedLinearIssue: string | null
  linkedLinearIssueWorkspaceId?: string | null
  linkedLinearIssueOrganizationUrlKey?: string | null
  /** Optional for backward compatibility — see Worktree.linkedGitLabMR. */
  linkedGitLabMR?: number | null
  /** Optional for backward compatibility — see Worktree.linkedGitLabIssue. */
  linkedGitLabIssue?: number | null
  /** Optional for backward compatibility — see Worktree.linkedBitbucketPR. */
  linkedBitbucketPR?: number | null
  /** Optional for backward compatibility — see Worktree.linkedAzureDevOpsPR. */
  linkedAzureDevOpsPR?: number | null
  /** Optional for backward compatibility — see Worktree.linkedGiteaPR. */
  linkedGiteaPR?: number | null
  linkedWorkItem?: WorkspaceLinkedItem | null
  linkedItems?: WorkspaceAttachment[]
  linkedTaskSourceContext?: TaskSourceContext | null
  isArchived: boolean
  /** Set while archived with the checkout removed from disk; restore recreates it from this branch. */
  archivedCheckout?: ArchivedCheckout
  isUnread: boolean
  isPinned: boolean
  sortOrder: number
  /** User-authored sidebar ordering. Higher values render earlier in Manual sort. */
  manualOrder?: number
  lastActivityAt: number
  /** See {@link Worktree.smartTier}. */
  smartTier?: SmartTier
  /** See {@link Worktree.smartAt}. */
  smartAt?: number
  /** See {@link Worktree.lastTerminalUseAt}. */
  lastTerminalUseAt?: number
  /** See {@link Worktree.createdAt}. Persisted to orca-data.json. */
  createdAt?: number
  /** See {@link Worktree.createdWithAgent}. Persisted to orca-data.json. */
  createdWithAgent?: TuiAgent
  /** See {@link Worktree.pendingFirstAgentMessageRename}. */
  pendingFirstAgentMessageRename?: boolean
  /** See {@link Worktree.firstAgentMessageRenameError}. */
  firstAgentMessageRenameError?: string | null
  sparseDirectories?: string[]
  sparseBaseRef?: string
  sparsePresetId?: string
  /** Intended create base for stale-base probes. Persisted metadata, not UI drift state. */
  baseRef?: string
  /** True when Orca checked out a pre-existing local branch that delete must not prune. */
  preserveBranchOnDelete?: boolean
  /** The user switched to or created the current branch in Orca, so first-work naming must not rename it. */
  branchNameIsUserChosen?: boolean
  /** See {@link Worktree.pushTarget}. Persisted so refreshed worktree lists keep the target. */
  pushTarget?: GitPushTarget
  /** Fork targets this workspace no longer pushes to; only deletion reads them, never published on `Worktree`. */
  formerPushTargets?: GitPushTarget[]
  /** See {@link Worktree.reviewLinkBranch}. Lives and dies with the review links. */
  reviewLinkBranch?: string
  /** Explicit marker stamped when Orca creates the worktree. */
  orcaCreatedAt?: number
  orcaCreationSource?: 'desktop' | 'runtime' | 'cli' | 'ssh'
  /** Workspace layout active when Orca created the worktree. */
  orcaCreationWorkspaceLayout?: OrcaWorkspaceLayout
  /** User-assigned workspace board status for manual sidebar organization. */
  workspaceStatus?: WorkspaceStatus
  diffComments?: DiffComment[]
  /** Prior path-derived IDs let session GC/hydration retain sessions across folder renames. Removed with the worktree. */
  priorWorktreeIds?: string[]
  mobileDiffReview?: MobileDiffReviewState
  /** System-owned provenance for workspaces created by automation new-per-run dispatches. */
  automationProvenance?: AutomationWorkspaceProvenance
  /** System-owned provenance for workspaces created via `orca worktree create`. */
  cliProvenance?: CliWorkspaceProvenance
  /** System-owned provenance for workspaces created by an orchestration worker dispatch. */
  orchestrationProvenance?: OrchestrationWorkspaceProvenance
  /** System-owned bot ownership stamped at create or Hand to bot. */
  botOwner?: WorkspaceBotOwner
  /** System-owned connector threads whose agents run here; never published on `Worktree`. */
  externalConversations?: ExternalConversationLink[]
  /** The move whose tabs for this workspace arrived after it, so a repeat never reopens closed ones. */
  stayedTabsFromMigration?: string
  /** What the host left out of them, for a repeat after a lost answer. */
  stayedTabsNotTaken?: OrcadStayedTabNotTaken[]
}

/** Every fork remote a deletion may have to clean up. */
export type SavedPushTargets = Pick<WorktreeMeta, 'pushTarget' | 'formerPushTargets'>
