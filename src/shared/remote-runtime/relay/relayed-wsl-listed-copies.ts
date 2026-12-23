import type { ExecutionHostId } from '../../execution-host/execution-host'
import {
  composeWorktreeHostIdentity,
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../worktree/host-qualified-identity'

export type RelayedWslCopies = {
  /** Relayed WSL host → the live direct pairing of the same server (relayedWslDirectCopies). */
  directHostByRelayedHost: ReadonlyMap<ExecutionHostId, ExecutionHostId>
  /** Host identities in use through the relay, which stay listed beside their direct copy. */
  inUseIdentities: ReadonlySet<string>
}

/** Lists each workspace of a server reached both ways once, under its direct pairing. Run it on the
 *  rows a list is about to show: a relayed row goes only when its direct copy is among them. */
export function withoutRelayedWslCopies<T>(
  rows: T[],
  identityOf: (row: T) => string,
  copies: RelayedWslCopies | undefined
): T[]
export function withoutRelayedWslCopies<T>(
  rows: readonly T[],
  identityOf: (row: T) => string,
  copies: RelayedWslCopies | undefined
): readonly T[]
export function withoutRelayedWslCopies<T>(
  rows: readonly T[],
  identityOf: (row: T) => string,
  copies: RelayedWslCopies | undefined
): readonly T[] {
  if (!copies?.directHostByRelayedHost.size) {
    return rows
  }
  const listed = new Set(rows.map(identityOf))
  return rows.filter((row) => {
    const identity = identityOf(row)
    const hostId = getExecutionHostIdFromWorktreeHostIdentity(identity)
    const directHostId = hostId && copies.directHostByRelayedHost.get(hostId)
    return (
      !directHostId ||
      copies.inUseIdentities.has(identity) ||
      !listed.has(
        composeWorktreeHostIdentity(directHostId, getWorktreeIdFromHostIdentity(identity))
      )
    )
  })
}
