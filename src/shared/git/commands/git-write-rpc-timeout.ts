// The host runs git writes with no deadline (gitCommandTimeoutMs): network, hooks or LFS take minutes.
// Clients keep their connect budget and wait up to 10 minutes for the reply.
export const GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS = 10 * 60_000

export const GIT_NETWORK_RPC_METHODS: ReadonlySet<string> = new Set([
  // The host polls GitHub for up to 3 minutes while a stacked pull request merges.
  'github.mergePR',
  'git.fetch',
  'git.pull',
  'git.fastForward',
  'git.push'
])

export const GIT_WRITE_RPC_METHODS: ReadonlySet<string> = new Set([
  ...GIT_NETWORK_RPC_METHODS,
  'git.commit',
  'git.completeMerge',
  'git.cherryPick',
  'git.revert',
  'git.sequencerContinue',
  'git.sequencerAbort',
  'git.abortMerge',
  'git.abortRebase',
  'git.rebaseFromBase',
  'git.switchBranch',
  'git.checkout',
  'git.createBranch',
  'git.stage',
  'git.bulkStage',
  'git.unstage',
  'git.bulkUnstage',
  'git.discard',
  'git.bulkDiscard',
  'git.resolveConflict',
  'git.taskFolderCommitMember',
  'git.taskFolderPushMember',
  'git.taskFolderPushReviewedMember'
])

export function gitWriteRpcResponseTimeoutMs(method: string): number | undefined {
  return GIT_WRITE_RPC_METHODS.has(method) ? GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS : undefined
}
