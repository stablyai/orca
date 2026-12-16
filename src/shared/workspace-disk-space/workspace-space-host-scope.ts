import {
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId
} from '../execution-host/execution-host'
import type { WorkspaceSpaceAnalysis } from './workspace-space-types'

export function isHostOwnedWorkspaceSpaceRow(row: {
  executionHostId?: string
  isRemote?: boolean
}): boolean {
  if (row.isRemote === true) {
    return false
  }
  if (row.executionHostId === undefined || row.executionHostId === LOCAL_EXECUTION_HOST_ID) {
    return true
  }
  return (
    row.isRemote === false && parseRoutableExecutionHostId(row.executionHostId)?.kind === 'runtime'
  )
}

export function filterHostOwnedWorkspaceSpaceAnalysis(
  analysis: WorkspaceSpaceAnalysis | null
): WorkspaceSpaceAnalysis | null {
  if (!analysis) {
    return null
  }
  const repos = analysis.repos.filter(isHostOwnedWorkspaceSpaceRow)
  const worktrees = analysis.worktrees.filter(isHostOwnedWorkspaceSpaceRow)
  if (repos.length === analysis.repos.length && worktrees.length === analysis.worktrees.length) {
    return analysis
  }
  return {
    scannedAt: analysis.scannedAt,
    totalSizeBytes: worktrees.reduce((sum, row) => sum + row.sizeBytes, 0),
    reclaimableBytes: worktrees.reduce((sum, row) => sum + row.reclaimableBytes, 0),
    worktreeCount: worktrees.length,
    scannedWorktreeCount: worktrees.filter((row) => row.status === 'ok').length,
    unavailableWorktreeCount:
      worktrees.filter((row) => row.status !== 'ok').length +
      repos.filter((repo) => repo.error !== null).length,
    repos,
    worktrees
  }
}
