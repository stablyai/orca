// A WSL host is one computer whichever route this client reaches it by: a paired machine relays it,
// or this client paired it directly. Both name the same running server, `RuntimeStatus.runtimeId`.
import {
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '../host-status/runtime-host-status'
import { parseRelayedWslHostEnvironmentId } from './relayed-wsl-host-id'
import type { RelayedWslHostView } from './relayed-wsl-host-view'

type StatusEntry = Pick<RuntimeEnvironmentStatus, 'status' | 'snapshot'>

export type RuntimeIdentityEnvironment = {
  id: string
  runtimeId?: string | null
}

/** The verified runtime a direct pairing names, falling back to the runtime its pairing saved. */
export function directEnvironmentRuntimeId(
  environment: RuntimeIdentityEnvironment,
  statuses: ReadonlyMap<string, StatusEntry> | undefined
): string | undefined {
  return (
    lastVerifiedRuntimeStatus(statuses?.get(environment.id))?.runtimeId ??
    environment.runtimeId ??
    undefined
  )
}

/** The running server a relayed WSL host names, from its own status or its machine's listing. */
export function relayedWslHostRuntimeId(
  relayed: Pick<RelayedWslHostView, 'environmentId' | 'runtimeId'>,
  statuses?: ReadonlyMap<string, StatusEntry>
): string | undefined {
  if (!parseRelayedWslHostEnvironmentId(relayed.environmentId)) {
    return undefined
  }
  return (
    relayed.runtimeId ??
    lastVerifiedRuntimeStatus(statuses?.get(relayed.environmentId))?.runtimeId ??
    undefined
  )
}

/** The configured direct pairings that reach the same running server as a relayed WSL host. */
export function directlyPairedTwinEnvironmentIds(
  relayed: Pick<RelayedWslHostView, 'environmentId' | 'runtimeId'>,
  args: {
    environments: readonly RuntimeIdentityEnvironment[]
    statuses?: ReadonlyMap<string, StatusEntry>
  }
): string[] {
  const runtimeId = relayedWslHostRuntimeId(relayed, args.statuses)
  if (!runtimeId) {
    return []
  }
  const twins: string[] = []
  const seen = new Set<string>()
  for (const environment of args.environments) {
    // Another relayed copy is no direct pairing, and a shared agent's host is nobody's computer.
    if (
      environment.id === relayed.environmentId ||
      parseRelayedWslHostEnvironmentId(environment.id) ||
      args.statuses?.get(environment.id)?.snapshot?.sharedHost ||
      seen.has(environment.id)
    ) {
      continue
    }
    if (directEnvironmentRuntimeId(environment, args.statuses) === runtimeId) {
      seen.add(environment.id)
      twins.push(environment.id)
    }
  }
  return twins
}
