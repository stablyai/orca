import type { PreservedWorktreeBranch, RemoveWorktreeResult } from '../../worktree/create-types'
import type { ExecutionHostId } from '../../execution-host/execution-host'

export function canOfferPreservedBranchCleanup(
  result?: RemoveWorktreeResult
): result is RemoveWorktreeResult & { preservedBranch: PreservedWorktreeBranch } {
  const branch = result?.preservedBranch
  return (
    !!branch && branch.reason !== 'protected' && (branch.reason !== 'unverified' || !!branch.head)
  )
}

export type PreservedBranchCleanup = {
  worktreeId: string
  branchName: string
  expectedHead?: string
  reason?: PreservedWorktreeBranch['reason']
  hostId?: ExecutionHostId
  runtimeEnvironmentId?: string
}

export function preservedBranchCleanupScopeKey(
  cleanup: Pick<PreservedBranchCleanup, 'worktreeId' | 'hostId' | 'runtimeEnvironmentId'>
): string {
  return [cleanup.hostId ?? '', cleanup.runtimeEnvironmentId ?? '', cleanup.worktreeId].join('\0')
}

export function preservedBranchCleanupKey(cleanup: PreservedBranchCleanup): string {
  return [
    preservedBranchCleanupScopeKey(cleanup),
    cleanup.branchName,
    cleanup.expectedHead ?? ''
  ].join('\0')
}
