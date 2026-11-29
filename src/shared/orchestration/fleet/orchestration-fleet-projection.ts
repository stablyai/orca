import type { AgentBackgroundWait } from '../../agent-status/lifecycle/agent-background-wait'
import type { FleetWorkerOutcome } from './orchestration-fleet-outcome-resolution'
import type { FleetAgentStatusEvidence } from './orchestration-fleet-agent-status-evidence'
import { createFleetStatusIndex, statusForFleetWorker } from './orchestration-fleet-status-index'
import {
  projectOrchestrationFleetAttention,
  type OrchestrationFleetAttention,
  type OrchestrationFleetAttentionCategory
} from './orchestration-fleet-attention'
import { projectOrchestrationFleetWorker } from './orchestration-fleet-worker-projection'

export const ORCHESTRATION_FLEET_PAGE_MAX = 100

export type FleetTerminalState =
  | 'active'
  | 'reclaimable'
  | 'retained'
  | 'release_pending'
  | 'release_unknown'
  | 'released'

export type FleetDurableWorker = {
  dispatchId: string
  taskId: string
  runId: string
  parentTaskId: string | null
  workerState: string
  dispatchStatus: string
  workerStage: string | null
  agentTerminalHandle: string | null
  paneKey: string | null
  worktreeId: string | null
  terminalState: FleetTerminalState | null
  pendingInput?: boolean
  pendingApproval?: boolean
  terminationReason?: 'operator_close' | 'signaled' | 'exited' | 'unknown' | null
  outcome?: FleetWorkerOutcome
  resource: {
    id: string
    ownerDispatchId: string
    worktreeId: string | null
    paneKey: string | null
    processIncarnation?: string | null
    endpointId?: string | null
    endpointIncarnation?: string | null
    hostScope: string | null
    ownershipState: string
    releaseState: string
    /** A scheduled automatic release; the coordinator owes no release of its own. */
    autoReleaseAt?: string | null
    updatedAt: string
  } | null
  /** Its terminal went to this follow-up, with the shared row it last held when one names it. */
  handedOn?: {
    toDispatchId: string
    resource: { id: string; ownerDispatchId: string; releaseState: string } | null
  } | null
}

export type FleetLiveness =
  | { verdict: 'live'; observedAt: number; source: 'agent_status' | 'execution_host' }
  | {
      verdict: 'unverifiable'
      reason:
        | 'missing_status'
        | 'stale_status'
        | 'future_status'
        | 'restored_unconfirmed'
        | 'host_unavailable'
        /** The host answered and lacks the fleet-snapshot capability; contact was never lost. */
        | 'capability_unsupported'
        /** Orca's own fleet budget ran out before it asked the host anything. */
        | 'home_budget_exhausted'
        /** The host answered and could not tell; contact was never lost. */
        | 'host_indeterminate'
        /** The saved environment now identifies a different Orca server. */
        | 'peer_changed'
        /** The Dispatch settled with no worker row, so no process was ever supervised. */
        | 'unsupervised_settled'
        /** Settled, and its terminal now runs a follow-up that has not released it. */
        | 'handed_on'
      observedAt?: number
      /** What the host could not verify, when it said. */
      detail?: string
    }
  | { verdict: 'exited'; source: 'resource_release' | 'worker_stop' | 'execution_host' }

/** A live worker's turn is open but its model has sent nothing since `since`, past the model-wait
 *  limit. `toolReturnedAt`: the quiet began when its last tool call returned. */
export type FleetModelWait = { since: number; toolReturnedAt?: number }

/** Why a chat's provider is not running: Orca retired it (idle window, account switch, outgrown
 *  launch, its own quit or update), or nothing recorded why. */
export type FleetChatEndReason = 'idle' | 'account-switch' | 'outgrown' | 'restart' | 'unknown'

/** Its latest launch against the one before: another account, the same, or not known. */
export type FleetLaunchAccount = 'changed' | 'same' | 'unknown'

/** A worker's own chat whose provider ended while its record on this host keeps the provider's
 *  history. That history is a fact; whether Orca would start a follow-up is a separate one. */
export type FleetNativeContinuation = {
  provider: string
  endReason: FleetChatEndReason
  accountAtLastLaunch: FleetLaunchAccount
  followUp: FleetFollowUp
}

/** What the Dispatch's follow-up plan says about mail to it: `planned` (a follow-up, in that chat
 *  when Orca can reopen it, if the send's own checks of the caller's Run and the workspace pass),
 *  refused, or no plan could be read. */
export type FleetFollowUp = 'planned' | 'refused' | 'unknown'

/** The structured host's verdict on a chat-mode worker, which has no terminal hook stream. */
export type FleetSessionObservation =
  /** `activity` is the session's own status row: its turn state and when it last changed. */
  | { status: 'live'; activity?: FleetAgentStatusEvidence }
  | { status: 'exited'; canResume?: true; native?: FleetNativeContinuation }
  | { status: 'unverifiable'; detail: string }

/** Report-only: a settled worker owes nothing, so this never changes `nextAction` or attention. */
export type FleetContinuation = {
  /** The host's record keeps the conversation's provider history; not a promise it resumes. */
  history: 'saved'
  endReason: FleetChatEndReason
  accountAtLastLaunch: FleetLaunchAccount
  /** The send to try, which still runs its own checks; absent unless the follow-up is `planned`. */
  followUp: FleetFollowUp
  argv?: string[]
}

export type FleetResourceProjection =
  | {
      state: 'owned' | 'transferred' | 'user_owned' | 'external' | 'released'
      id: string
      ownerDispatchId: string
      releaseState: string
      terminalState: FleetTerminalState | null
    }
  | { state: 'absent'; reason: 'unsupervised' | 'not_materialized' }

export type FleetNextAction = {
  /** `recover` = proven exit with no worker outcome; resume an addressable chat or inspect the transcript. */
  kind: 'inspect' | 'release' | 'recover' | 'none'
  argv: string[]
}

export type OrchestrationFleetWorker = {
  id: string
  dispatchId: string
  taskId: string
  runId: string
  role: 'worker'
  parent: { taskId: string } | null
  provider: { id: string; model: string | null } | null
  host: { kind: 'local' | 'remote'; id: string }
  workspace: { id: string; kind: 'folder_or_worktree' } | null
  stage: {
    worker: string
    dispatch: string
    detail: string | null
    activity: 'working' | 'blocked' | 'waiting' | 'done' | 'unknown'
    /** Its turn ended while its own background tasks still run, as its last status row says. Absent
     *  otherwise, and from older hosts. */
    backgroundWait?: AgentBackgroundWait
    /** Working, but its model has been silent past the model-wait limit. Absent otherwise, after an
     *  Orca restart until the silence is seen again, and from older hosts. */
    modelWait?: FleetModelWait
  }
  outcome: FleetWorkerOutcome
  liveness: FleetLiveness
  evidence: {
    durable: true
    liveStatus: 'fresh' | 'stale' | 'unavailable' | 'redacted_restore'
    lastObservedAt: number | null
  }
  resource: FleetResourceProjection
  /** When Orca releases this settled worker's terminal on its own, from the host that owns it. */
  autoReleaseAt?: string
  /** A settled worker whose chat ended but stays resumable; absent unless its host proved that. */
  continuation?: FleetContinuation
  nextAction: FleetNextAction
  attention: OrchestrationFleetAttention
}

export type OrchestrationFleetPage = {
  workers: OrchestrationFleetWorker[]
  page: {
    limit: number
    total: number
    hasMore: boolean
    nextCursor: string | null
  }
}

/** Recompute attention with newer host verdicts; liveness-only derivation lost unverifiable outcomes. */
export function refreshOrchestrationFleetLivenessAttention(worker: OrchestrationFleetWorker): void {
  const had = (category: OrchestrationFleetAttentionCategory): boolean =>
    worker.attention.categories.includes(category)
  worker.attention = projectOrchestrationFleetAttention({
    isRoot: worker.parent === null,
    outcome: worker.outcome,
    pendingInput: had('input'),
    pendingGuidance: had('guidance'),
    pendingApproval: had('approval'),
    interrupted: had('interruption'),
    liveness: worker.liveness
  })
}

export function projectOrchestrationFleet(args: {
  workers: readonly FleetDurableWorker[]
  statuses: readonly FleetAgentStatusEvidence[]
  /** Chat-mode workers' host verdicts; undefined selects the terminal path. */
  observeSession?: (worker: FleetDurableWorker) => FleetSessionObservation | undefined
  /** The worker's current model-wait stall, from the watch that measured it. */
  modelWaitFor?: (dispatchId: string) => FleetModelWait | undefined
  now?: number
  cursor?: string
  limit?: number
}): OrchestrationFleetPage {
  const limit = Math.min(
    ORCHESTRATION_FLEET_PAGE_MAX,
    Math.max(1, Math.floor(args.limit ?? ORCHESTRATION_FLEET_PAGE_MAX))
  )
  const cursorIndex = args.cursor
    ? args.workers.findIndex((worker) => worker.dispatchId === args.cursor)
    : -1
  const start = cursorIndex >= 0 ? cursorIndex + 1 : 0
  const rows = args.workers.slice(start, start + limit)
  const statusIndex = createFleetStatusIndex(args.statuses, rows)
  const now = args.now ?? Date.now()
  const workers = rows.map((worker) =>
    projectOrchestrationFleetWorker(
      worker,
      statusForFleetWorker(worker, statusIndex),
      now,
      args.observeSession?.(worker),
      args.modelWaitFor
    )
  )
  const hasMore = start + workers.length < args.workers.length
  return {
    workers,
    page: {
      limit,
      total: args.workers.length,
      hasMore,
      nextCursor: hasMore ? (rows.at(-1)?.dispatchId ?? null) : null
    }
  }
}
