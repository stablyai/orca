import type { WorktreeMemory } from '../../diagnostics/process-stats-types'
import type { FederationServerLease } from '../federation/federation-lease-contract'
import type { HostJob } from '../hosts/host-job-contract'
import type { HostPoolStatus } from '../hosts/host-pool-contract'
import type { RegisteredHost } from '../hosts/host-registry-contract'

/** The coordinator as the dashboard shows it: one replica, or the leader of an HA set. */
export type CoordinatorReplicaStatus =
  | { mode: 'basic' }
  /** HA is on but its status could not be read now. */
  | { mode: 'unavailable' }
  | {
      mode: 'ha'
      replicaId: string
      leader: string | null
      leaderSince: string | null
      lastTakeoverAt: string | null
      replicaLagMs: number | null
      epoch: number | null
    }

/** What the fleet log records; payloads carry ids, names and reasons only (shown on phones). */
export const FLEET_EVENT_KINDS = [
  'host_suspect',
  'host_live',
  'host_away',
  'host_woke',
  'host_restarted',
  'host_lost',
  'host_left',
  /** Retired for good (the owner removed it, or its pool deleted or replaced its pod): details
   *  keep its name and pool so the history still names it. */
  'host_removed',
  'host_drain_started',
  'host_drain_ended',
  'worker_moved',
  'worker_resumed',
  'worker_move_failed',
  'pool_member_created',
  'pool_member_suspended',
  'pool_member_resumed',
  'pool_member_removed',
  'pool_member_failed',
  'start_queued',
  'start_blocked',
  'commits_shared',
  'files_sent',
  'space_reclaimed'
] as const
export type FleetEventKind = (typeof FLEET_EVENT_KINDS)[number]

export type FleetEvent = {
  id: number
  at: string
  kind: FleetEventKind
  environmentId: string | null
  /** The host's or pool's display name when the event was recorded. */
  name: string | null
  pool: string | null
  dispatchId: string | null
  /** worker_moved/worker_resumed: where it came from and the archived turn it continued from. */
  fromName?: string | null
  /** worker_moved/worker_resumed: the Dispatch it left, so the history shows that one as moved. */
  fromDispatchId?: string | null
  toName?: string | null
  turn?: number | null
  /** Why: an away/lost reason, the limit that blocked a start, a pool member's size class; for a
   *  transfer, what moved (commits or files and their size). */
  reason?: string | null
  /** host_removed: workers fenced on it (stopped in history) when it was removed with them. */
  fencedWorkers?: number
}

/** Why a host was retired (host_removed's reason). */
export const HOST_REMOVED_REASONS = [
  'owner',
  'pod-deleted',
  'pod-replaced',
  'pool-removed'
] as const
export type HostRemovedReason = (typeof HOST_REMOVED_REASONS)[number]

export type FleetEventInput = Omit<FleetEvent, 'id' | 'at'>

/** A move asked for while the worker was in a turn: it runs at the turn's end. */
export type FleetQueuedMove = {
  /** The target as asked (`here`, a server's name or id). */
  to: string
  toName: string
  requestedAt: string
  /** Set once the turn ended and the move runs: it can no longer be cancelled or replaced. */
  startedAt?: string | null
  /** What may make it fail at the turn's end, found when it was queued. */
  warning: string | null
}

/** What a ready worker does now, read from its session's or pane's status. */
export type FleetWorkerActivity = 'working' | 'waiting' | 'idle' | 'stopped'

/** A saved account as the Fleet page names it: never its email. */
export type FleetWorkerAccountName = {
  /** Null: the coordinator's System default login. */
  accountId: string | null
  /** The name the owner gave it; null when unnamed. */
  name: string | null
  /** Its place among the saved accounts (1-based), shown when it has no name. */
  ordinal: number | null
}

/** The coordinator account a worker on another host runs on through the credential gateway. */
export type FleetWorkerAccount = FleetWorkerAccountName & {
  agent: 'claude' | 'codex'
  /** It moves with the coordinator's selected account; false: kept on this one. */
  followsSelected: boolean
  /** Not the coordinator's selected account now, e.g. a kept worker after a switch. */
  offSelected: boolean
  /** Its last model call hit a usage limit: until then (epoch ms), null when no reset is known. */
  limitedUntil?: number | null
  /** While limited: another saved account with room, which "Continue on" moves it to. */
  continueOn?: FleetWorkerAccountName | null
}

/** A worker as a host row lists it. */
export type FleetHostWorker = {
  dispatchId: string
  taskId: string | null
  title: string | null
  agent: string | null
  status: string | null
  startedAt: string | null
  queuedMove?: FleetQueuedMove | null
  /** Set for this coordinator's own ready workers; null when their status cannot be read, absent
   *  from older coordinators and for work on other hosts. */
  activity?: FleetWorkerActivity | null
  /** Set for a worker that runs on one of this coordinator's accounts; absent when it runs on its
   *  host's own login, and from older coordinators. */
  account?: FleetWorkerAccount
}

/** A command job as a host row lists it (no worktree path). */
export type FleetHostJob = Pick<HostJob, 'jobId' | 'command' | 'state' | 'createdAt'> & {
  /** The repo a pool pod clones for the job before it runs. */
  seeding?: string
}

/** A pool as the dashboard lists it; its quota headroom is the last one read, with its time. */
export type FleetPool = HostPoolStatus & { headroomAt: string | null }

/** A project's cap on workers at once, and how many run now. */
export type FleetProjectLimit = { projectKey: string; maxWorkers: number; running: number }

/** A drain in progress, per worker it has to move; command jobs there end on their own. */
export type FleetDrainWorkerState = 'waiting_for_turn' | 'moving' | 'moved' | 'failed'
export type FleetHostDrain = {
  since: string
  workers: { dispatchId: string; state: FleetDrainWorkerState; reason: string | null }[]
}

export type FleetHost = Omit<RegisteredHost, 'probeError'> & {
  lease: Pick<
    FederationServerLease,
    | 'lastSeenAt'
    | 'suspectSince'
    | 'awaySince'
    | 'awayReason'
    | 'lostAt'
    | 'lostReason'
    | 'condition'
    | 'awayExpected'
    | 'evidence'
  > | null
  workers: FleetHostWorker[]
  jobs: FleetHostJob[]
  drain: FleetHostDrain | null
}

/** Each section reads apart; one that failed carries its error and the rest still show. */
export type FleetSnapshot = {
  at: string
  coordinator: CoordinatorReplicaStatus
  hosts: { items: FleetHost[]; error?: string }
  pools: { items: FleetPool[]; error?: string }
  projects: { items: FleetProjectLimit[]; error?: string }
  events: { items: FleetEvent[]; error?: string }
}

/** The subscribe stream: a change (new events) or a tick telling the client to re-read the snapshot. */
export type FleetStreamMessage =
  | { type: 'ready'; revision: number }
  | { type: 'changed'; revision: number; events: FleetEvent[] }
  | { type: 'tick'; revision: number }
  | { type: 'end' }

export const FLEET_EVENTS_PAGE_MAX = 200

/** The refusal every fleet call answers while the owner has the Fleet page turned off. */
export const FLEET_FEATURE_OFF_CODE = 'feature_off'

/** Advertised while the coordinator's owner has the Fleet page on; the phone shows its screen then. */
export const FLEET_DASHBOARD_RUNTIME_CAPABILITY = 'orchestration.fleet-dashboard.v1'

/** Advertised with the Fleet page: orchestration.fleetHostMemory answers each host's usage by workspace. */
export const FLEET_HOST_MEMORY_RUNTIME_CAPABILITY = 'orchestration.fleet-host-memory.v1'

/** A host's terminals and their processes by workspace; null when the host is too old to say. */
export type FleetHostMemory = { worktrees: WorktreeMemory[] | null }
