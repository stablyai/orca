// Push, pull, fetch, and fast-forward have no host-side deadline; cap the remote RPC wait at 10 minutes.
export const GIT_NETWORK_RPC_TIMEOUT_MS = 10 * 60_000

export const GIT_NETWORK_RPC_METHODS: ReadonlySet<string> = new Set([
  'git.fetch',
  'git.pull',
  'git.fastForward',
  'git.push'
])
