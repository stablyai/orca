import type { WorkspaceStatusWarning } from '../../workspace/status/workspace-status-warning'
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
  WorkspaceLineage,
  WorktreeLineage
} from '../../worktree/lineage-types'
import type {
  DetectedWorktreeListResult,
  GitHubPrStartPoint,
  GitPushTarget,
  GitWorktreeInfo,
  Worktree
} from '../../worktree/types'

export type WorktreeWithLineage = Worktree & {
  parentWorktreeId?: string | null
  childWorktreeIds?: string[]
  lineage?: WorktreeLineage | null
  /** worktree.show/set: the host's workspace record; older hosts omit it. */
  workspaceLineage?: WorkspaceLineage | null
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
type CallerParent = { parent: CrossStoreParentRef; source: CrossStoreInferredSource }
type MrStartPoint = { baseBranch: string; compareBaseRef?: string; pushTarget?: GitPushTarget }

export type WorktreeRpcResults = {
  'worktree.adoptProvisionedRoot': CreateWorktreeResult
  'worktree.create': CreateWorktreeResult
  'worktree.detectedList': DetectedWorktreeListResult & { removalReceipt?: WorktreeRemovalReceipt }
  'worktree.forceDeleteBranch': ForceDeleteWorktreeBranchResult
  'worktree.lineageList': LineageListResponse
  'worktree.list': RuntimeWorktreeListResult
  'worktree.previewNestedRemoval': GitWorktreeInfo[]
  'worktree.resolveCallerParent': CallerParent | { reason: string }
  'worktree.resolveMrBase': MrStartPoint | { error: string }
  'worktree.resolvePrBase': GitHubPrStartPoint | { error: string }
  'worktree.rm': RuntimeWorktreeRemoveResult
  'worktree.runApprovedSetup': RunApprovedWorktreeSetupResult
  'worktree.set': { worktree: WorktreeWithLineage; warnings?: WorkspaceStatusWarning[] }
  'worktree.show': { worktree: Worktree }
  'worktree.startTerminals': { started: true; tabsFailed?: true }
}
