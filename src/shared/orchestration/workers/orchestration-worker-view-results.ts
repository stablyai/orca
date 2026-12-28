// What workerShow, workerList, workerRelease and an older host's workerRead answer, as the CLI reads it.
import type { HostRunLocation } from '../../execution-host/host-run-location'
import type { RuntimeTerminalRead } from '../../terminal/runtime/runtime-terminal-contracts'
import type { PlacementExplanation } from '../hosts/host-placement-explain'
import type { WorkerAttachment } from './worker-attach-contract'

export type WorkerProjection = {
  runId?: string
  outcome?: string | null
  provider?: { id: string; model: string | null } | null
  host: { id: string }
  workspace?: { id: string } | null
  /** `backgroundWait`: its turn ended while its own background tasks still run (absent from older hosts). */
  /** `modelWait`: working, but its model has sent nothing since `since` (absent from older hosts). */
  stage: {
    activity: string
    backgroundWait?: { since: number; commands: string[] }
    modelWait?: { since: number; toolReturnedAt?: number }
  }
  liveness: { verdict: string; detail?: string }
  evidence?: { lastObservedAt: number | null }
  nextAction: { argv: string[] }
  attention?: { categories: string[]; requiresAction?: boolean }
  // An absent resource carries only its state.
  resource?: { state?: string; terminalState?: string | null } | null
  autoReleaseAt?: string
}

export type WorkerShowResult = {
  /** Why a selector placed it on its host, and why not each other one; null when none did. */
  placement?: PlacementExplanation | null
  /** What this agent is attached to (worker-start --with), and the agents attached to it. */
  attachedTo?: WorkerAttachment
  attachments?: WorkerAttachment[]
  dispatch: {
    id: string
    /** Hosts before v1.4.199 name it `task_id`. */
    taskId?: string
    runId?: string
    status: string
    followUpOf?: string | null
    /** The newest Dispatch that continued this worker; absent when unread, on a paired server or an older host. */
    followedBy?: string | null
    progressNote?: string | null
    progressUpdatedAt?: string | null
  } | null
  worker: {
    startOptions?: unknown
    dispatchId?: string
    state: string
    stage: string
    /** Hosts before v1.4.199 name it `agent_terminal_handle`. */
    agentTerminalHandle?: string | null
    worktreeId?: string | null
    lastError?: string | null
  }
  projection?: WorkerProjection | null
  terminalResource?: {
    releaseState?: string | null
    terminalHandle?: string | null
  } | null
  /** The follow-up this worker's terminal went to. */
  handedOnTo?: string | null
  observation?: { agentWait?: { source: string; reason?: string } | null; reason?: string }
  /** Present only for a worker a paired server runs; without `asOf` that server answered, not this Orca's record. */
  server?: Omit<RemoteWorkerServer, 'asOf'> & { asOf?: string; reachable?: boolean }
  lastReport?: string | null
  autoReleaseAt?: string | null
  /** The paired Orca whose Run here coordinates this worker. */
  coordinatedFrom?: string | null
}

/** A worker a paired server runs, as this Orca names that server and last heard from it. */
export type RemoteWorkerServer = { name: string; asOf: string; repaired?: true }

export type WorkerListResult = {
  workers: {
    dispatchId: string
    taskId: string
    runId: string
    workerState: string
    dispatchStatus: string
    agentTerminalHandle: string | null
    terminalState: string | null
    coordinatedFrom?: string | null
    resource?: { worktreeId?: string | null; autoReleaseAt?: string | null } | null
    projection?: WorkerProjection
    /** Only on a worker a paired server runs, listed from this Orca's record of it. */
    server?: RemoteWorkerServer
    /** Where it runs; absent from an Orca that predates it. */
    host?: HostRunLocation
  }[]
  counts: Record<string, number>
  page?: { hasMore: boolean; nextCursor: string | null; total: number }
  warnings?: string[]
  partialHostErrors?: {
    environmentId: string
    name: string
    code: string
    dispatchIds: string[]
  }[]
}

export type LegacyWorkerReadResult = {
  dispatchId: string
  terminal: RuntimeTerminalRead
}

export type WorkerReleaseResult = {
  dispatchId: string
  state: string
  reason?: string
  processAction: string
  archive: { source: string | null; status: string | null } | null
  recovery?: string
  lastError?: string
}
