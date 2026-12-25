// A paired machine's WSL host that this client is also paired with directly: one server, two
// routes. The direct pairing stands for it; the relayed copy folds into it as an alias, so the
// host and its agents are listed once while anything opened through the relay still routes there.
// Matched on what both routes already report (no read of its own, which could wake a host): the
// server's store identity (installationId) and, when both name one, the process serving it
// (runtimeId), which keeps two copies of one store apart. Never on a name.
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type {
  ExecutionHostRegistryEntry,
  RuntimeStatusByEnvironmentId
} from '../../execution-host/execution-host-registry-entry'
import { runtimeHostConnectionStateForEntry } from '../host-status/runtime-host-connection-state'
import { lastVerifiedRuntimeStatus } from '../host-status/runtime-host-status'
import { parseRelayedWslHostEnvironmentId } from './relayed-wsl-host-id'
import type { RelayedWslHostView } from './relayed-wsl-host-view'
import { isFollowableRelayedWslHost } from './relayed-wsl-hosts'

type DirectIdentity = { environmentId: string; installationId: string; runtimeId?: string }

/** Each directly paired server's identity, only while this client's link to it is live (the verdict
 *  bot listings use). Kept snapshots outlive the link, so a disconnected, redialling or revoked
 *  pairing has none: its relayed copy, which may be the only route that works, shows again. */
function directIdentities(
  environments: readonly { id: string }[],
  statuses: RuntimeStatusByEnvironmentId | undefined
): DirectIdentity[] {
  return environments.flatMap((environment) => {
    const entry = statuses?.get(environment.id)
    const connection = runtimeHostConnectionStateForEntry(entry)
    if (connection !== 'connected' && connection !== 'workspace-window-closed') {
      return []
    }
    const status = lastVerifiedRuntimeStatus(entry)
    const installationId = status?.hostDescriptor?.installationId
    return installationId
      ? [
          {
            environmentId: environment.id,
            installationId,
            ...(status.runtimeId ? { runtimeId: status.runtimeId } : {})
          }
        ]
      : []
  })
}

/** Relayed WSL host environment id → the directly paired environment that is the same server.
 *  One to one only: a relayed host matching two direct pairings could be either, and a direct
 *  pairing matched by two relayed hosts (a cloned distro) can't stand for both. A relayed host
 *  asleep, stopped or unrelayable never folds: its row keeps the Wake or the reason it's out,
 *  which the direct pairing can't offer. */
export function relayedWslDirectCopies(
  views: readonly RelayedWslHostView[],
  environments: readonly { id: string }[],
  statuses: RuntimeStatusByEnvironmentId | undefined
): ReadonlyMap<string, string> {
  const copies = new Map<string, string>()
  const directs = directIdentities(environments, statuses)
  if (directs.length === 0) {
    return copies
  }
  const claims = new Map<string, number>()
  for (const view of views) {
    if (!view.installationId || !isFollowableRelayedWslHost(view)) {
      continue
    }
    const matches = directs.filter(
      (direct) =>
        // The machine relaying it is never its direct copy, even if it reports the same store.
        direct.environmentId !== view.pairedEnvironmentId &&
        direct.installationId === view.installationId &&
        (direct.runtimeId === undefined ||
          view.runtimeId === undefined ||
          direct.runtimeId === view.runtimeId)
    )
    const [match] = matches
    if (matches.length === 1 && match) {
      copies.set(view.environmentId, match.environmentId)
      claims.set(match.environmentId, (claims.get(match.environmentId) ?? 0) + 1)
    }
  }
  for (const [relayed, direct] of copies) {
    if ((claims.get(direct) ?? 0) > 1) {
      copies.delete(relayed)
    }
  }
  return copies
}

/** The id a saved choice routes by. A relayed WSL host folded into its direct pairing keeps its
 *  own id: projects set up through the relay are set up under it, so following the fold would
 *  miss them (and fall through to another host). Other merged ids resolve to the row shown. */
export function executionHostRouteId(
  hostsById: ReadonlyMap<ExecutionHostId, { id: ExecutionHostId }>,
  hostId: ExecutionHostId
): ExecutionHostId {
  return isRelayedWslExecutionHostId(hostId) ? hostId : (hostsById.get(hostId)?.id ?? hostId)
}

export function isRelayedWslExecutionHostId(hostId: ExecutionHostId): boolean {
  const parsed = parseExecutionHostId(hostId)
  return (
    parsed?.kind === 'runtime' && parseRelayedWslHostEnvironmentId(parsed.environmentId) !== null
  )
}

/** Folds each relayed copy into the row standing for its direct pairing, as an SSH host and its
 *  managed server fold: pickers and bot options show one row, and either id resolves to it. */
export function foldRelayedWslDirectCopies(
  hosts: Map<ExecutionHostId, ExecutionHostRegistryEntry>,
  copies: ReadonlyMap<string, string>
): void {
  for (const [relayedEnvironmentId, directEnvironmentId] of copies) {
    const relayedId = toRuntimeExecutionHostId(relayedEnvironmentId)
    const directId = toRuntimeExecutionHostId(directEnvironmentId)
    const relayed = hosts.get(relayedId)
    const direct = hosts.get(directId)
    // The direct pairing may itself be folded (into its SSH host): fold into the row shown for it.
    const shown = direct?.mergedIntoHostId ? hosts.get(direct.mergedIntoHostId) : direct
    if (!relayed || !shown) {
      continue
    }
    hosts.set(shown.id, { ...shown, aliasHostIds: [...(shown.aliasHostIds ?? []), relayedId] })
    hosts.set(relayedId, { ...relayed, mergedIntoHostId: shown.id })
  }
}
