export type GitDeleteUpstreamBranchRequest = {
  /** The branch the caller saw checked out; a switched HEAD refuses instead of deleting another upstream. */
  localBranch: string
  /** The upstream the user confirmed, e.g. `origin/feature`; any other resolved target refuses. */
  upstreamName: string
  /** The merged review's head commit; a branch that moved past it is kept. */
  reviewHeadSha?: string
  /** The review's target branch, which must never be deleted through this path. */
  baseBranch?: string
}

export type GitDeleteUpstreamBranchResult = {
  status: 'deleted' | 'already-deleted'
  remoteName: string
  branchName: string
}
