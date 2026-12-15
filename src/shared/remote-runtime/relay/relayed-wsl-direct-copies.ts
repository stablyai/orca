// A paired machine's WSL host that this client is also paired with directly: one server, two
// routes. The direct pairing stands for it; the relayed copy folds into it as an alias, so the
// host and its agents are listed once while anything opened through the relay still routes there.
// Matched on what both routes already report (no read of its own, E9): the server's store
// identity (installationId) and, when both name one, the process serving it (runtimeId), which
// keeps two copies of one store apart. Never on a name.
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

type Environments = readonly { id: string }[]
type DirectPairings = {
  all: string[]
  byRuntime: Map<string | undefined, string[]>
}

const directIndexes = new WeakMap<
  RuntimeStatusByEnvironmentId,
  { environments: Environments; byInstallation: Map<string, DirectPairings> }
>()

// The same status snapshot can be viewed through different pairing catalogs.
function directIdentities(
  environments: Environments,
  statuses: RuntimeStatusByEnvironmentId
): Map<string, DirectPairings> {
  const cached = directIndexes.get(statuses)
  if (cached?.environments === environments) {
    return cached.byInstallation
  }
  const byInstallation = new Map<string, DirectPairings>()
  for (const { id } of environments) {
    const entry = statuses.get(id)
    const connection = runtimeHostConnectionStateForEntry(entry)
    // Kept snapshots outlive the link. A disconnected pairing must leave its relay visible.
    if (connection !== 'connected' && connection !== 'workspace-window-closed') {
      continue
    }
    const status = lastVerifiedRuntimeStatus(entry)
    const installationId = status?.hostDescriptor?.installationId
    if (!installationId) {
      continue
    }

    let pairings = byInstallation.get(installationId)
    if (!pairings) {
      pairings = { all: [], byRuntime: new Map() }
      byInstallation.set(installationId, pairings)
    }
    pairings.all.push(id)
    const runtimeId = status.runtimeId || undefined
    const ids = pairings.byRuntime.get(runtimeId)
    if (ids) {
      ids.push(id)
    } else {
      pairings.byRuntime.set(runtimeId, [id])
    }
  }
  directIndexes.set(statuses, { environments, byInstallation })
  return byInstallation
}

function uniqueDirectCopy(pairings: DirectPairings, view: RelayedWslHostView): string | undefined {
  // Without a runtime on either route the store alone decides.
  const candidates =
    view.runtimeId === undefined
      ? [pairings.all]
      : [pairings.byRuntime.get(view.runtimeId), pairings.byRuntime.get(undefined)]
  let match: string | undefined
  for (const ids of candidates) {
    if (!ids) {
      continue
    }
    for (const id of ids) {
      if (id === view.pairedEnvironmentId) {
        continue
      }
      if (match !== undefined) {
        return undefined
      }
      match = id
    }
  }
  return match
}

/** Relayed WSL host environment id → the directly paired environment that is the same server.
 *  One to one only: a relayed host matching two direct pairings could be either, and a direct
 *  pairing matched by two relayed hosts (a cloned distro) can't stand for both. A relayed host
 *  asleep, stopped or unrelayable never folds: its row keeps the Wake or the reason it's out,
 *  which the direct pairing can't offer. */
export function relayedWslDirectCopies(
  views: readonly RelayedWslHostView[],
  environments: Environments,
  statuses: RuntimeStatusByEnvironmentId | undefined
): ReadonlyMap<string, string> {
  const copies = new Map<string, string>()
  if (!statuses || views.length === 0 || environments.length === 0) {
    return copies
  }
  const directs = directIdentities(environments, statuses)
  const claims = new Map<string, number>()
  for (const view of views) {
    if (!view.installationId || !isFollowableRelayedWslHost(view)) {
      continue
    }
    const pairings = directs.get(view.installationId)
    const match = pairings && uniqueDirectCopy(pairings, view)
    if (match !== undefined) {
      copies.set(view.environmentId, match)
      claims.set(match, (claims.get(match) ?? 0) + 1)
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
