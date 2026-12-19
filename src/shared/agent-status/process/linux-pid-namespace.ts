import { readlink } from 'node:fs/promises'
import { readHookAgentProcess, type AgentProcessIdentity } from './agent-process-presence'

let hostLinuxPidNamespace: string | null | undefined
let hostLinuxPidNamespaceRead: Promise<void> | undefined

/** Reads this host's Linux PID namespace (`pid:[inode]`) once, asynchronously so the hook path
 *  never blocks on `/proc`. Null outside Linux or when `/proc/self/ns/pid` cannot be read. A hook
 *  listener awaits this before it accepts hooks; until it settles, foreign namespaces read as unknown. */
export function primeHostLinuxPidNamespace(): Promise<void> {
  if (hostLinuxPidNamespace !== undefined) {
    return Promise.resolve()
  }
  if (process.platform !== 'linux') {
    hostLinuxPidNamespace = null
    return Promise.resolve()
  }
  hostLinuxPidNamespaceRead ??= readlink('/proc/self/ns/pid').then(
    (target) => {
      hostLinuxPidNamespace = /^pid:\[\d+\]$/.test(target) ? target : null
    },
    () => {
      hostLinuxPidNamespace = null
    }
  )
  return hostLinuxPidNamespaceRead
}

/** This host's Linux PID namespace, or null outside Linux, when unreadable, or before
 *  `primeHostLinuxPidNamespace` settles. A process's own PID namespace never changes. */
export function readHostLinuxPidNamespace(): string | null {
  return hostLinuxPidNamespace ?? null
}

/** True when a Linux process identity was captured in a different PID namespace than this host,
 *  so its namespace-local PID cannot be probed against this host's `/proc` table. */
export function isForeignLinuxPidNamespace(
  identity: Pick<AgentProcessIdentity, 'platform' | 'pidNamespace'> | undefined,
  hostPidNamespace: string | null = readHostLinuxPidNamespace()
): boolean {
  return Boolean(
    identity?.platform === 'linux' &&
    identity.pidNamespace &&
    hostPidNamespace &&
    identity.pidNamespace !== hostPidNamespace
  )
}

export { readHookAgentProcess }

/** Reads a hook's agent process only when it lives in a PID namespace this host can probe. */
export function readHostHookAgentProcess(
  source: string,
  value: unknown,
  hostPidNamespace: string | null = readHostLinuxPidNamespace()
): AgentProcessIdentity | undefined {
  const identity = readHookAgentProcess(source, value)
  return identity && !isForeignLinuxPidNamespace(identity, hostPidNamespace) ? identity : undefined
}

/** Reads both the host-probeable process and the reported sender presence (including foreign namespaces). */
export function readHookAgentPresenceContext<T extends string>(
  source: T,
  value: unknown,
  hostPidNamespace: string | null = readHostLinuxPidNamespace()
): {
  hostProcess: AgentProcessIdentity | undefined
  reportedPresence: { agent: T; process: AgentProcessIdentity } | undefined
} {
  const reported = readHookAgentProcess(source, value)
  return {
    hostProcess:
      reported && !isForeignLinuxPidNamespace(reported, hostPidNamespace) ? reported : undefined,
    reportedPresence: reported ? { agent: source, process: reported } : undefined
  }
}

// Start the one-time read at load, before any hook listener accepts hooks or saved rows.
void primeHostLinuxPidNamespace()
