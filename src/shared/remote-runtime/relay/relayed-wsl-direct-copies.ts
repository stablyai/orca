// A paired machine's WSL host that this client is also paired with directly: one server, two
// routes. The direct pairing stands for it; the relayed copy folds into it as an alias, so the
// host and its agents are listed once while anything opened through the relay still routes there.
// Matched on what both routes already report (no read of its own, E9): the server's store
// identity (installationId) and, when both name one, the process serving it (runtimeId), which
// keeps two copies of one store apart. Never on a name.
import { toRuntimeExecutionHostId, type ExecutionHostId } from '../../execution-host/execution-host'
import type {
  ExecutionHostRegistryEntry,
  RuntimeStatusByEnvironmentId
} from '../../execution-host/execution-host-registry-entry'
import { runtimeHostConnectionStateForEntry } from '../host-status/runtime-host-connection-state'
import { lastVerifiedRuntimeStatus } from '../host-status/runtime-host-status'
import type { RelayedWslHostView } from './relayed-wsl-host-view'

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
 *  Only a relayed host matching exactly one direct pairing folds: one matching two could be either. */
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
  for (const view of views) {
    if (!view.installationId) {
      continue
    }
    const matches = directs.filter(
      (direct) =>
        direct.environmentId !== view.pairedEnvironmentId &&
        direct.installationId === view.installationId &&
        (direct.runtimeId === undefined ||
          view.runtimeId === undefined ||
          direct.runtimeId === view.runtimeId)
    )
    if (matches.length === 1 && matches[0]) {
      copies.set(view.environmentId, matches[0].environmentId)
    }
  }
  return copies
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
