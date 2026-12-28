import type { ExecutionHostId } from '../execution-host/execution-host'
import type { TaskSourceContext } from '../work-items/task-source-context'
import type { TuiAgent } from '../agent-launch/catalog/tui-agent'
import type { DiffComment } from '../file-review/diff-comment-types'
import type { SmartTier } from '../sidebar-list/sorting/sort-stamps'
import type { OrcadRetainedMarker } from '../remote-runtime/orcad-lifecycle/orcad-retained-marker'
import type { ExternalConversationLink } from '../connectors/external-conversation-link'
import type { TaskFolderMemberCheckout } from '../project/task-folder/task-folder-types'
import type {
  OrchestrationWorkspaceProvenance,
  WorkspaceBotOwner,
  WorkspaceCreatorProvenance,
  WorkspaceLinkedItem,
  WorkspaceAttachment,
  WorkspaceStatus
} from '../worktree/types'

export type FolderWorkspaceStatusOwner = { hostId: ExecutionHostId; createdAt: number }

export type FolderWorkspace = {
  id: string
  projectGroupId: string
  /** Optional owning Project ID when this folder workspace is a multi-repo TaskFolder. */
  projectId?: string
  /** Materialized member checkouts when this workspace spans multiple project repos/folders. */
  taskFolderMembers?: TaskFolderMemberCheckout[]
  /** Extra sandbox root paths outside folderPath required by attached members. */
  taskFolderExtraRoots?: string[]
  name: string
  folderPath: string
  /** SSH target ID for folder workspaces whose folder path lives remotely. */
  connectionId?: string | null
  /** Catalog snapshot only. A resolved null belongs to the listing host, even if its group changes. */
  connectionResolved?: true
  /** Renderer-owned host stamp for host-qualified folder catalogs. */
  executionHostId?: ExecutionHostId | null
  /** Authenticated client that created this workspace. Missing means unknown legacy origin. */
  creatorProvenance?: WorkspaceCreatorProvenance
  /** System-owned provenance for workspaces created by an orchestration worker dispatch. */
  orchestrationProvenance?: OrchestrationWorkspaceProvenance
  /** System-owned bot ownership stamped at create or Hand to bot. */
  botOwner?: WorkspaceBotOwner
  linkedTask: WorkspaceLinkedItem | null
  linkedItems?: WorkspaceAttachment[]
  linkedTaskSourceContext?: TaskSourceContext | null
  comment: string
  isArchived: boolean
  isUnread: boolean
  isPinned: boolean
  sortOrder: number
  /** User-authored sidebar ordering. Higher values render earlier in Manual sort. */
  manualOrder?: number
  workspaceStatus?: WorkspaceStatus
  workspaceStatusRevision?: number
  workspaceStatusMoveId?: string
  createdWithAgent?: TuiAgent
  pendingFirstAgentMessageRename?: boolean
  firstAgentMessageRenameError?: string | null
  lastActivityAt: number
  smartTier?: SmartTier
  smartAt?: number
  lastTerminalUseAt?: number
  createdAt: number
  updatedAt: number
  diffComments?: DiffComment[]
  /** Local row a WSL host now owns, kept for a downgrade; set only by the mover's retention pass. */
  orcadRetained?: OrcadRetainedMarker
  /** See {@link WorktreeMeta.externalConversations}. */
  externalConversations?: ExternalConversationLink[]
}
