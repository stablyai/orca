export type GitDeleteUpstreamBranchRequest = {
  /** The branch the caller saw checked out; a switched HEAD refuses instead of deleting another upstream. */
  localBranch: string
  /** The review's target branch, which must never be deleted through this path. */
  baseBranch?: string
}

export type GitDeleteUpstreamBranchResult = {
  status: 'deleted' | 'already-deleted'
  remoteName: string
  branchName: string
}
