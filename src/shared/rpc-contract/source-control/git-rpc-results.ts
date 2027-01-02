import type { GitBlameResult } from '../../git/blame/git-blame-types'
import type { GitCommitActionResult } from '../../git/commands/git-commit-action'
import type { GitMutationInFlight } from '../../git/commands/git-mutation-in-flight'
import type {
  GitBranchCompareResult,
  GitCommitCompareResult,
  GitDiffResult
} from '../../git/diff/git-diff-compare-types'
import type { GitHistoryItemRef, GitHistoryResult } from '../../git/history/git-history-types'
import type { GitStageWorktreeScopeReceipt } from '../../git/paths/git-stage-worktree-scope'
import type { GitForkSyncResult } from '../../git/remotes/git-fork-sync'
import type { RemoteRepoWebLink } from '../../git/remotes/remote-repo-web-link'
import type {
  ContinueRebaseResult,
  GitConflictOperation,
  GitPullResult,
  GitStatusResult,
  GitUpstreamStatus,
  RebaseFromBaseResult
} from '../../git/status/git-status-types'
import type { GitCommitOutcome } from '../../host-copy/host-copy'
import type { MultiRepoWorkspaceStatusSnapshot } from '../../project/source-control/multi-repo-source-control-types'
import type { BulkDiscardReply } from '../../source-control/listing/source-control-discard-all-sequence'
import type { TextGenerationFailureFields } from '../../text-generation/text-generation-failure-copy'
import type {
  LocalBaseBranchSyncResult,
  LocalBaseBranchUndoResult
} from '../../worktree/base-refs/local-base-branch-sync'
import type {
  RuntimeGitCheckoutResult,
  RuntimeGitLocalBranches,
  RuntimeGitSwitchResult
} from '../../worktree/catalog/runtime-worktree-contracts'
import type { StaleWorktreeBaseRetryResult } from '../../worktree/base-refs/stale-worktree-base'
import type { WorktreeAtRiskLocalFiles } from '../../worktree/removal/at-risk-local-files'

export type RuntimeGenerateCommitMessageResult =
  | { success: true; message: string; agentLabel?: string }
  | ({ success: false; canceled?: boolean } & TextGenerationFailureFields)

export type RuntimeGeneratePullRequestFieldsResult =
  | {
      success: true
      fields: { base: string; title: string; body: string; draft: boolean }
      agentLabel?: string
      branchChangedByPreparation?: boolean
    }
  | ({
      success: false
      canceled?: boolean
      branchChangedByPreparation?: boolean
    } & TextGenerationFailureFields)

type Ok = { ok: true }
type TaskFolderPushResult = { branch: string; remote: string; compareUrl: string | null }

export type GitRpcResults = {
  'git.abortMerge': Ok
  'git.abortRebase': Ok
  'git.atRiskLocalFiles': WorktreeAtRiskLocalFiles
  'git.blame': GitBlameResult
  'git.branchCompare': GitBranchCompareResult
  'git.branchDiff': GitDiffResult
  'git.bulkDiscard': Ok & BulkDiscardReply
  'git.bulkStage': Ok & Partial<GitStageWorktreeScopeReceipt>
  'git.bulkUnstage': Ok
  'git.cancelGenerateCommitMessage': Ok
  'git.cancelGeneratePullRequestFields': Ok
  'git.checkIgnored': string[]
  'git.checkout': RuntimeGitCheckoutResult
  'git.cherryPick': GitCommitActionResult
  'git.commit': GitCommitOutcome
  'git.commitCompare': GitCommitCompareResult
  'git.commitDiff': GitDiffResult
  'git.completeMerge': GitCommitOutcome
  'git.conflictOperation': GitConflictOperation
  'git.continueRebase': ContinueRebaseResult
  'git.createBranch': GitCommitActionResult
  'git.diff': GitDiffResult
  'git.discard': Ok
  'git.fastForward': Ok & GitPullResult
  'git.fetch': Ok
  'git.forkSync': GitForkSyncResult
  'git.generateCommitMessage': RuntimeGenerateCommitMessageResult
  'git.generatePullRequestFields': RuntimeGeneratePullRequestFieldsResult
  'git.history': GitHistoryResult
  'git.localBaseBranchSyncStatus': LocalBaseBranchSyncResult | { status: 'running' | 'unknown' }
  'git.localBranches': RuntimeGitLocalBranches
  'git.mutationInFlight': GitMutationInFlight
  'git.pull': Ok & GitPullResult
  'git.push': Ok
  'git.rebaseAutoStash': { autoStash: boolean }
  'git.rebaseFromBase': Ok & RebaseFromBaseResult
  'git.refs': GitHistoryItemRef[]
  'git.remoteCommitUrl': string | null
  'git.remoteFileUrl': string | null
  'git.remoteRepoLink': RemoteRepoWebLink | null
  'git.resolveConflict': Ok
  'git.retryStaleBase': StaleWorktreeBaseRetryResult
  'git.revert': GitCommitActionResult
  'git.sequencerAbort': { ok: boolean }
  'git.sequencerContinue': GitCommitActionResult | { ok: boolean }
  'git.stage': Ok
  'git.status': GitStatusResult
  'git.submoduleStatus': GitStatusResult
  'git.switchBranch': RuntimeGitSwitchResult
  'git.syncLocalBaseBranch': LocalBaseBranchSyncResult
  'git.taskFolderCommitMember': {
    commitHash: string
    committedStagedOnly: boolean
    statusToken?: string
  }
  'git.taskFolderMemberDiff': { diff: string }
  'git.taskFolderPushMember': TaskFolderPushResult
  'git.taskFolderPushReviewedMember': TaskFolderPushResult
  'git.taskFolderStatus': MultiRepoWorkspaceStatusSnapshot
  'git.undoLocalBaseBranchSync': LocalBaseBranchUndoResult
  'git.unstage': Ok
  'git.upstreamStatus': GitUpstreamStatus
}
