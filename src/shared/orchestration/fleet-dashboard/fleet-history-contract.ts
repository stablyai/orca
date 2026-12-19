/** How a finished piece of work ended, as the fleet history shows it. */
export const FLEET_WORK_OUTCOMES = ['done', 'failed', 'stopped', 'moved'] as const
export type FleetWorkOutcome = (typeof FLEET_WORK_OUTCOMES)[number]

/** Where a worker ran: this coordinator (`local`), a paired host, or a pool pod. */
export type FleetWorkPlace = {
  environmentId: string
  /** The host's or pod's display name; null for this coordinator. */
  name: string | null
  pool: string | null
}

export type FleetHistoryWork = {
  dispatchId: string
  taskId: string | null
  title: string | null
  agent: string | null
  place: FleetWorkPlace
  startedAt: string | null
  endedAt: string | null
  outcome: FleetWorkOutcome
  /** Its workspace is still recorded, so Open can find its chat or terminal. */
  openable: boolean
}

export const FLEET_POD_CHANGES = ['created', 'deleted', 'failed', 'suspended', 'resumed'] as const
export type FleetPodChange = (typeof FLEET_POD_CHANGES)[number]

/** One pod scaled up or down in a pool, from the fleet log. */
export type FleetHistoryPod = {
  id: number
  at: string
  pool: string
  pod: string | null
  change: FleetPodChange
  /** A size class or the reason a pod was deleted. */
  reason: string | null
}

/** Finished work and pod changes since `since`, newest first; truncated when the row cap cut it. */
export type FleetHistory = {
  at: string
  since: string
  work: FleetHistoryWork[]
  pods: FleetHistoryPod[]
  truncated: boolean
}

export const FLEET_HISTORY_DEFAULT_HOURS = 24
/** The fleet log keeps 7 days; history never asks further back. */
export const FLEET_HISTORY_MAX_HOURS = 168
export const FLEET_HISTORY_DEFAULT_LIMIT = 200
export const FLEET_HISTORY_MAX_LIMIT = 500

/** Advertised with the Fleet page: orchestration.fleetHistory answers finished work and pod changes. */
export const FLEET_HISTORY_RUNTIME_CAPABILITY = 'orchestration.fleet-history.v1'
