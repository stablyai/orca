import { readlink } from 'node:fs/promises'
import type { AgentProcessIdentity } from './agent-process-presence'

/** Null when unknown: outside Linux, or `/proc/self/ns/pid` is unreadable. */
let hostPidNamespace: string | null | undefined = process.platform === 'linux' ? undefined : null
let hostPidNamespaceRead: Promise<void> | undefined

/** The one read of this host's PID namespace while it is pending; undefined once it is known. */
export function pendingHostPidNamespaceRead(): Promise<void> | undefined {
  if (hostPidNamespace !== undefined) {
    return undefined
  }
  hostPidNamespaceRead ??= readlink('/proc/self/ns/pid').then(
    (namespace) => {
      hostPidNamespace = namespace
    },
    () => {
      hostPidNamespace = null
    }
  )
  return hostPidNamespaceRead
}

/** The process to record for a hook, or undefined when its PID names nothing on this host because a
 *  sandbox's own PID namespace assigned it. */
export function readHostVisibleProcess(
  reported: AgentProcessIdentity | undefined
): AgentProcessIdentity | undefined {
  if (!reported?.pidNamespace) {
    return reported
  }
  const { pidNamespace, ...recorded } = reported
  return hostPidNamespace && pidNamespace !== hostPidNamespace ? undefined : recorded
}
