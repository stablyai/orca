import { readlinkSync } from 'node:fs'
import { readHookAgentProcess, type AgentProcessIdentity } from './agent-process-presence'

let hostLinuxPidNamespace: string | null | undefined

/** This host's Linux PID namespace (`pid:[inode]`), cached because a process's own PID namespace
 *  never changes. Null outside Linux or when `/proc/self/ns/pid` cannot be read. */
export function readHostLinuxPidNamespace(): string | null {
  if (hostLinuxPidNamespace !== undefined) {
    return hostLinuxPidNamespace
  }
  if (process.platform !== 'linux') {
    hostLinuxPidNamespace = null
    return null
  }
  try {
    const target = readlinkSync('/proc/self/ns/pid')
    hostLinuxPidNamespace = /^pid:\[\d+\]$/.test(target) ? target : null
  } catch {
    hostLinuxPidNamespace = null
  }
  return hostLinuxPidNamespace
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

/** Reads a hook's agent process only when it lives in a PID namespace this host can probe. */
export function readHostHookAgentProcess(
  source: string,
  value: unknown,
  hostPidNamespace: string | null = readHostLinuxPidNamespace()
): AgentProcessIdentity | undefined {
  const identity = readHookAgentProcess(source, value)
  return identity && !isForeignLinuxPidNamespace(identity, hostPidNamespace) ? identity : undefined
}
