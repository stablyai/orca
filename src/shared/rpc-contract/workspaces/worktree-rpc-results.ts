import type { CheckpointRead, CheckpointHistory, CheckpointReceipt } from './worktree-checkpoint'
import type { WorkspaceSleepOutcome } from '../../workspace/lifecycle/workspace-sleep'
import type { WorkspaceStatusWarning } from '../../workspace/status/workspace-status-warning'
import type {
  BranchAutoRenameDismissResult,
  BranchAutoRenameRetryAvailability,
  BranchAutoRenameRetryResult
} from '../../worktree/branch-auto-rename-attempt'
import type {
  RuntimeWorktreeListResult,
  RuntimeWorktreeRemoveResult
} from '../../worktree/catalog/runtime-worktree-contracts'
import type {
  CreateWorktreeResult,
  ForceDeleteWorktreeBranchResult,
  RemoveWorktreeResult,
  RunApprovedWorktreeSetupResult
} from '../../worktree/create-types'
import type {
  CrossStoreInferredSource,
  CrossStoreParentRef,
  CrossStoreWorkspaceLineage,
  WorkspaceLineage,
  WorktreeLineage
} from '../../worktree/lineage-types'
import type {
  DetectedWorktreeListResult,
  GitHubPrStartPoint,
  GitLabMrStartPoint,
  GitWorktreeInfo,
  WorkspaceBotOwner,
  Worktree
} from '../../worktree/types'

export type WorktreeWithLineage = Worktree & {
  parentWorktreeId?: string | null
  childWorktreeIds?: string[]
  lineage?: WorktreeLineage | null
  /** worktree.show/set: the host's workspace record; older hosts omit it. */
  workspaceLineage?: WorkspaceLineage | null
  /** A parent in another Orca store; older hosts omit it. */
  crossStoreLineage?: CrossStoreWorkspaceLineage | null
  git?: GitWorktreeInfo
}

/** For a workspace without a saved parent, worktree.show names the task that made it in a parentless record. */
type ParentlessLineage = Omit<WorkspaceLineage, 'parentWorkspaceKey'> & {
  parentWorkspaceKey?: undefined
}

export type ShownWorktree = Omit<WorktreeWithLineage, 'workspaceLineage'> & {
  workspaceLineage?: WorkspaceLineage | ParentlessLineage | null
}

export type LineageListResponse = {
  unchanged?: boolean
  revision?: string
  lineage?: Record<string, WorktreeLineage>
  workspaceLineage?: Record<string, WorkspaceLineage>
  crossStoreLineage?: Record<string, unknown>
  installationId?: string
}

type WorktreeRemovalReceipt = { worktreeId: string; hostId: string; result: RemoveWorktreeResult }
type CallerParent = {
  parent: CrossStoreParentRef
  source: CrossStoreInferredSource
  botOwner?: WorkspaceBotOwner
}

export type WorktreeActivateResult = {
  repoId: string
  worktreeId: string
  activated: boolean
  /** Hosts before v1.4.132 omit it. */
  sleepingAgentWake?: 'requested' | 'unsupported-headless' | 'not-applicable'
  /** Hosts before v1.4.283 omit it. */
  hostWindow?: 'requested' | 'none' | 'unavailable'
}

export type WorktreeRpcResults = {
  'worktree.activate': WorktreeActivateResult
  'worktree.adoptProvisionedRoot': CreateWorktreeResult
  'worktree.autoName.availability': BranchAutoRenameRetryAvailability
  'worktree.autoName.dismiss': BranchAutoRenameDismissResult
  'worktree.autoName.retry': BranchAutoRenameRetryResult
  'worktree.autoName.wait': BranchAutoRenameRetryResult | null
  'worktree.create': CreateWorktreeResult & { agentTerminalHandle?: string }
  'worktree.detectedList': DetectedWorktreeListResult & { removalReceipt?: WorktreeRemovalReceipt }
  'worktree.forceDeleteBranch': ForceDeleteWorktreeBranchResult
  'worktree.lineageList': LineageListResponse
  'worktree.list': RuntimeWorktreeListResult
  'worktree.previewNestedRemoval': GitWorktreeInfo[]
  'worktree.resolveCallerParent': CallerParent | { reason: string }
  'worktree.resolveMrBase': GitLabMrStartPoint | { error: string }
  'worktree.resolvePrBase': GitHubPrStartPoint | { error: string }
  'worktree.rm': RuntimeWorktreeRemoveResult
  'worktree.runApprovedSetup': RunApprovedWorktreeSetupResult
  'worktree.set': { worktree: WorktreeWithLineage; warnings?: WorkspaceStatusWarning[] }
  'worktree.checkpoint.get': CheckpointRead
  'worktree.checkpoint.set': CheckpointReceipt
  'worktree.checkpoint.history': CheckpointHistory
  'worktree.show': { worktree: ShownWorktree; botOwned?: true }
  /** A host before v1.4.239 names only the workspace, as does any host that answers on acceptance. */
  'worktree.sleep': { worktreeId: string } & Partial<WorkspaceSleepOutcome>
}
