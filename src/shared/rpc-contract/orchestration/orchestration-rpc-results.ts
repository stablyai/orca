import type { RunCheckpoint, RunCheckpointView } from '../../orchestration/run-checkpoint'
import type { DisplacedCoordinator } from '../../orchestration/displaced-coordinator'
import type { OrchestrationAskResult } from '../../orchestration/mailbox/orchestration-ask-result'
import type {
  OrchestrationCheckResult,
  OrchestrationMessageSummary
} from '../../orchestration/mailbox/orchestration-check-output'
import type {
  OrchestrationSendResult,
  OrchestrationUnsentResult
} from '../../orchestration/mailbox/orchestration-send-result'
import type {
  OrchestrationCallerShowResult,
  OrchestrationPartyLocationResult,
  OrchestrationSessionActiveRunsResult,
  OrchestrationSessionAddressResult
} from '../../orchestration/orchestration-caller-status'
import type { OrchestrationMutationRequestShowResult } from '../../orchestration/orchestration-mutation-request'
import type {
  ResetRemovedWork,
  RunRemovedWork
} from '../../orchestration/orchestration-removed-work'
import type { OrchestrationSessionWorkersResult } from '../../orchestration-session-workers'
import type { OrchestrationWorkerReadResult } from '../../orchestration/workers/orchestration-worker-output'
import type { WorkerStartReceipt } from '../../orchestration/workers/orchestration-worker-start-result'
import type { OrchestrationWorkerTranscriptResult } from '../../orchestration/workers/orchestration-worker-transcript'
import type { WorkerStopReceipt } from '../../orchestration/workers/orchestration-worker-stop-receipt'
import type {
  LegacyWorkerReadResult,
  WorkerListResult,
  WorkerReleaseResult,
  WorkerShowResult
} from '../../orchestration/workers/orchestration-worker-view-results'
import type { FleetModelWait } from '../../orchestration/fleet/orchestration-fleet-projection'
import type {
  RuntimeTerminalInteractiveWait,
  RuntimeTerminalRead
} from '../../terminal/runtime/runtime-terminal-contracts'

type RunSummary = { id: string; objective: string }
type BoundRun = RunSummary & { consumer_generation: number }
type DispatchSummary = { id: string; task_id: string; status: string }
type GateSummary = { id: string; task_id: string; status: string }

type OrchestrationTask = {
  id: string
  spec: string
  task_title?: string | null
  display_name?: string | null
  status: string
  assignee_handle?: string | null
  dispatch_id?: string | null
  /** Set only when the latest attempt failed; absent from older hosts. */
  failed_attempt_status?: 'failed' | 'circuit_broken'
  last_failure?: string | null
  spec_truncated?: boolean
  deps?: string
  parent_id?: string | null
  result?: string | null
}

export type FederatedFleetObservation = {
  status: 'live' | 'unverifiable' | 'exited'
  exactWorker: boolean
  reason?: string
  /** Hosts that release settled workers on their own report it; older hosts omit both. */
  released?: boolean
  autoReleaseAt?: string
  modelWait?: FleetModelWait
}

/** What the home server reads of a worker on this host. Older hosts omit the optional fields. */
type FederationWorkerShowResult = {
  dispatchId: string
  runtimeEpoch: string
  attachment: {
    state: string
    stage: string
    last_error: string | null
    worktree_id: string | null
    terminal_handle: string | null
    setup_state: string
    effects: unknown[]
    residualResources: unknown[]
  }
  autoReleaseAt?: string | null
  keptOpen?: boolean
  terminal: unknown
  observation: {
    status: string
    exactWorker: boolean
    reason?: string
    /** Absence is unknown, not "not waiting". */
    agentWait?: RuntimeTerminalInteractiveWait | null
    modelWait?: FleetModelWait
  }
}

/** Hosts store and send more columns than these; only what a caller reads is named. */
export type OrchestrationRpcResults = {
  'orchestration.approvalAnswer': {
    approvalId: string
    option: string
    reasonMessageId: string | null
  }
  'orchestration.ask': OrchestrationAskResult
  'orchestration.brief': {
    dispatchId: string
    taskId: string
    fetchedAt: string | null
    preamble: string
  }
  'orchestration.callerShow': OrchestrationCallerShowResult
  'orchestration.check': OrchestrationCheckResult
  'orchestration.dispatch': {
    dispatch: DispatchSummary | null
    injected?: boolean
    dryRun?: boolean
    preamble?: string
  }
  'orchestration.dispatchShow': {
    dispatch: (DispatchSummary & { assignee_handle?: string | null }) | null
    preamble?: string
  }
  'orchestration.federationAck': { dispatchId: string; acknowledgedThrough: number }
  'orchestration.federationFleetSnapshot': {
    runtimeEpoch: string
    items: { dispatchId: string; observation: FederatedFleetObservation }[]
  }
  'orchestration.federationImport': {
    dispatchId: string
    acknowledgedThrough: number
    imported: number
  }
  'orchestration.federationRead': {
    dispatchId: string
    runtimeEpoch: string
    terminal: RuntimeTerminalRead
  }
  'orchestration.federationReadOutput': {
    dispatchId: string
    runtimeEpoch: string
    output: OrchestrationWorkerReadResult
  }
  'orchestration.federationShow': FederationWorkerShowResult
  'orchestration.gateCreate': { gate: GateSummary }
  'orchestration.gateList': {
    gates: (GateSummary & { question: string; options?: string; resolution?: string | null })[]
    count: number
    runId?: string
  }
  'orchestration.gateResolve': { gate: GateSummary & { resolution: string | null } }
  'orchestration.inbox': {
    messages: OrchestrationMessageSummary[]
    count: number
    otherMailboxes?: string[]
  }
  'orchestration.partyLocation': OrchestrationPartyLocationResult
  'orchestration.partyOpen': OrchestrationPartyLocationResult
  'orchestration.reply': {
    message: { id: string }
    warnings?: { message: string }[]
    next?: string
  }
  'orchestration.requestShow': OrchestrationMutationRequestShowResult
  'orchestration.reset': { reset: string; removed?: ResetRemovedWork }
  'orchestration.checkpointHistory': { runId: string; history: RunCheckpoint[] }
  'orchestration.checkpointSet': { runId: string; revision: number; savedAt: string }
  'orchestration.checkpointShow': RunCheckpointView
  'orchestration.runCreate': { run: BoundRun }
  'orchestration.runCurrent': { run: RunSummary | null; next?: string }
  'orchestration.runList': {
    runs: (RunSummary & { legacy: number })[]
    /** Hosts before v1.4.163 answer every Run at once, without it. */
    nextCursor?: string | null
  }
  'orchestration.runShow': {
    run: BoundRun & { legacy: number; created_at: string }
    removedWork?: RunRemovedWork
  }
  'orchestration.runUse': {
    run: BoundRun
    previousCoordinator?: DisplacedCoordinator
    supportsCheckpointRead?: true
  }
  'orchestration.send': OrchestrationSendResult | OrchestrationUnsentResult
  'orchestration.sessionActiveRuns': OrchestrationSessionActiveRunsResult
  'orchestration.sessionAddress': OrchestrationSessionAddressResult
  'orchestration.sessionWorkers': OrchestrationSessionWorkersResult
  'orchestration.taskCreate': { task: { id: string; status: string } }
  'orchestration.taskList': {
    tasks: OrchestrationTask[]
    count: number
    runId?: string
    legacyReadOnly?: boolean
  }
  'orchestration.taskUpdate': {
    task: { id: string; status: string }
    dispatchId?: string
    progressNote?: string
    progressUpdatedAt?: string
  }
  'orchestration.workerAbandon': { dispatchId: string; state: string; warning: string }
  'orchestration.workerList': WorkerListResult
  'orchestration.workerRead': OrchestrationWorkerReadResult | LegacyWorkerReadResult
  'orchestration.workerRelease': WorkerReleaseResult
  'orchestration.workerRetain': WorkerReleaseResult
  'orchestration.workerShow': WorkerShowResult
  'orchestration.workerStart': WorkerStartReceipt
  'orchestration.workerStop': WorkerStopReceipt
  'orchestration.workerTranscript': OrchestrationWorkerTranscriptResult
}
