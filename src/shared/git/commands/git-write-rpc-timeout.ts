// The host runs git writes with no deadline (gitCommandTimeoutMs): sync can stall on the network and
// commit-making writes run hooks. Clients keep their connect budget and wait up to 10 minutes for the reply.
export const GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS = 10 * 60_000

export const GIT_NETWORK_RPC_METHODS: ReadonlySet<string> = new Set([
  'git.fetch',
  'git.pull',
  'git.fastForward',
  'git.push',
  'git.deleteUpstreamBranch'
])

export const GIT_WRITE_RPC_METHODS: ReadonlySet<string> = new Set([
  ...GIT_NETWORK_RPC_METHODS,
  'git.commit',
  'git.completeMerge',
  'git.cherryPick',
  'git.revert',
  'git.sequencerContinue'
])
