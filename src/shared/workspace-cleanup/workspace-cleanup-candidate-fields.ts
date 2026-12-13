import type { DiffComment } from '../file-review/diff-comment-types'
import type { HostedReviewInfo } from '../source-control/hosted-review/hosted-review-contracts'

export type WorkspaceCleanupDiffCommentTimes = readonly Pick<DiffComment, 'createdAt'>[]

/** Canonical identity can hold a workspace even when no current provider state is available. */
export type WorkspaceCleanupHostedReviewEvidence = {
  provider: 'gitea'
  repoId: string
  repoPath: string
  number: number
  url: string
  /** Conflicting known/provider identities keep the row while retaining the known URL for holds. */
  identityUnverified?: true
  /** Present only for this pass's own provider read; cached fallback supplies identity alone. */
  state?: HostedReviewInfo['state']
  headSha?: HostedReviewInfo['headSha']
}

export function shortWorkspaceCleanupBranchName(branch: string): string {
  return branch.replace(/^refs\/heads\//, '') || 'HEAD'
}

export function getNewestWorkspaceCleanupDiffCommentAt(
  diffComments: WorkspaceCleanupDiffCommentTimes | undefined
): number | null {
  if (!diffComments || diffComments.length === 0) {
    return null
  }
  // Large persisted note arrays can exceed JavaScript's spread argument limit.
  let newest = diffComments[0]?.createdAt ?? null
  for (let index = 1; index < diffComments.length; index += 1) {
    const createdAt = diffComments[index]?.createdAt
    if (createdAt !== undefined && (newest === null || createdAt > newest)) {
      newest = createdAt
    }
  }
  return newest
}
