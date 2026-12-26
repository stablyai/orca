/** A paired server is a remote host (a person browses, opens and drives it); only a fleet worker
 *  takes work placement starts. stopping: leaving the fleet, its workers move away first. */
export const HOST_FLEET_ROLES = ['worker', 'stopping', 'remote'] as const
export type HostFleetRole = (typeof HOST_FLEET_ROLES)[number]

/** Why a host is a worker: this coordinator, a worker join, a pool member, or the owner's choice. */
export const HOST_WORKER_VIA = ['coordinator', 'join', 'pool', 'owner'] as const
export type HostWorkerVia = (typeof HOST_WORKER_VIA)[number]

/** What a start can require of its host beyond room. */
export const HOST_CAPABILITIES = ['computer-use'] as const
export type HostCapability = (typeof HOST_CAPABILITIES)[number]

/** ready: offered and usable now; unavailable: offered but not usable now (reason); off: not offered. */
export const COMPUTER_USE_STATES = ['ready', 'unavailable', 'off'] as const
export type ComputerUseState = (typeof COMPUTER_USE_STATES)[number]

/** What a host says about computer use for work its coordinator places there. */
export type HostComputerUse = { state: ComputerUseState; reason: string | null }

export const REMOTE_HOST_REFUSAL =
  'is a remote host, not a fleet worker (a person makes it one with Use as fleet worker in Fleet, or it joins with a worker join link)'

export const STOPPING_HOST_REFUSAL = 'is leaving the fleet'

/** Why the host's role keeps work off it, or null; a host listed without a role is a worker. */
export function fleetRoleRefusal(host: { fleetRole?: HostFleetRole }): string | null {
  if (host.fleetRole === 'remote') {
    return REMOTE_HOST_REFUSAL
  }
  return host.fleetRole === 'stopping' ? STOPPING_HOST_REFUSAL : null
}

/** Why the host lacks a capability the work requires, or null when it has them all. */
export function capabilityRefusal(
  host: { facts: { computerUse?: HostComputerUse | null } | null },
  capabilities: readonly HostCapability[] | undefined
): string | null {
  if (!capabilities?.includes('computer-use')) {
    return null
  }
  const offered = host.facts?.computerUse ?? null
  if (offered === null) {
    return 'did not say whether it offers computer use'
  }
  if (offered.state === 'off') {
    return 'does not offer computer use'
  }
  return offered.state === 'unavailable'
    ? `offers computer use but cannot use it now (${offered.reason ?? 'unknown reason'})`
    : null
}

export function parseHostCapabilities(value: unknown): HostCapability[] {
  if (!Array.isArray(value)) {
    return []
  }
  return HOST_CAPABILITIES.filter((known) => value.includes(known))
}

/** What use-as-worker / stop-worker did: the host's role now. */
export type HostFleetRoleResult = { environmentId: string; name: string; fleetRole: HostFleetRole }
