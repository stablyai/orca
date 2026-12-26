import type { HostResources, HostRoom } from './host-resources-contract'
import type { HostComputerUse, HostFleetRole, HostWorkerVia } from './host-fleet-role-contract'

/** The coordinator's one record of the hosts it can place work on: the paired servers, plus itself. */

/** This Orca itself, as a placement target: work placed here runs without `--on`. */
export const COORDINATOR_HOST_ID = 'local'

export const HOST_CLASSES = ['coordinator', 'server', 'laptop', 'ephemeral'] as const
export type HostClass = (typeof HOST_CLASSES)[number]

/** What a host may receive from this coordinator: owner gets account grants, none gets nothing. */
export const HOST_TRUST_TIERS = ['owner', 'restricted', 'none'] as const
export type HostTrustTier = (typeof HOST_TRUST_TIERS)[number]

/** Light work is reviews and small edits; heavy work is builds, tests and long agent runs. */
export const WORK_WEIGHTS = ['light', 'heavy'] as const
export type WorkWeight = (typeof WORK_WEIGHTS)[number]

/** The lease states placement reads from liveness; null where no lease is kept for the host. */
export type HostLeaseState = 'live' | 'suspect' | 'away' | 'left' | 'lost'

/** One agent login a host reports: the agent and a comparable key, never the account itself. */
export type HostLogin = { agent: string; key: string }

/** What the host says about itself (claims for fit, never for trust). */
export type HostFacts = {
  os: string | null
  appVersion: string | null
  machineName: string | null
  installationId: string | null
  /** Agent CLIs found on the host, or null when it could not say. */
  agents: string[] | null
  /** Capacity it reported; null from an older host (absent in facts stored before it existed). */
  resources?: HostResources | null
  /** Computer use it offers its coordinator; null or absent from a host that does not say. */
  computerUse?: HostComputerUse | null
  observedAt: string
}

/** Written only by this coordinator's owner; never from the host. */
export type HostSettings = {
  hostClass: HostClass
  accepts: WorkWeight[]
  trust: HostTrustTier
  labels: Record<string, string>
  /** At most this many workers at once; null for no cap. */
  maxWorkers: number | null
}

export type RegisteredHost = HostSettings & {
  environmentId: string
  name: string
  facts: HostFacts | null
  /** Read live from liveness; null when liveness keeps no lease for it (or for this coordinator). */
  leaseState: HostLeaseState | null
  /** Workers this coordinator runs there now, placed or local. */
  load: number
  /** Set when the host's reported identity changed since it was registered; its trust was reset. */
  identityChangedAt: string | null
  /** Its reserve, disk floor and the RAM this coordinator's work holds there (host-list only). */
  room?: HostRoom
  /** Why the host did not answer the facts probe of this listing; absent when it was not asked. */
  probeError?: string | null
  /** The owner is draining it: no new work is placed there until it is undrained. */
  draining?: boolean
  /** With the worker fleet on: whether placement may use it (absent: a worker, as before). */
  fleetRole?: HostFleetRole
  /** Why it is a worker; null for a remote host. */
  workerVia?: HostWorkerVia | null
}

export type HostListResult = { hosts: RegisteredHost[] }

export function defaultHostSettings(environmentId: string): HostSettings {
  return environmentId === COORDINATOR_HOST_ID
    ? { hostClass: 'coordinator', accepts: ['light'], trust: 'owner', labels: {}, maxWorkers: null }
    : {
        hostClass: 'server',
        accepts: ['light', 'heavy'],
        trust: 'none',
        labels: {},
        maxWorkers: null
      }
}

/**
 * A worker limit is the owner's opt-in: with none, a host takes work while its resources have room.
 * This ceiling only stops runaway starts on a host with no limit; a limit set above it wins.
 */
export const UNLIMITED_WORKERS_CEILING = 64

/** The highest per-member limit a host pool takes (on-demand pods stay at MAX_POD_SLOTS). */
export const MAX_MEMBER_WORKERS = 64

/** The owner's limit for the host; null: no count limit, resource fit alone decides. */
export function effectiveMaxWorkers(host: Pick<RegisteredHost, 'maxWorkers'>): number | null {
  return host.maxWorkers
}

/** orchestration.hostRemove refusals besides forbidden, not_found and invalid_argument. */
export const HOST_REMOVE_ERROR_CODES = {
  /** Its lease is live: nothing was removed. */
  live: 'host_live',
  /** It runs workers and force was not given; the message says how many. */
  busy: 'host_busy'
} as const

/** A fleet host retired for good; its history stays in Fleet history. */
export type HostRemoveResult = {
  environmentId: string
  name: string
  removed: true
  /** Workers that ran there, stopped (fenced) with it. */
  fencedWorkers: number
}
