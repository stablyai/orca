import type { WithRunLocation } from '../../execution-host/host-run-location'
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

/** Each row names where it runs (absent from an Orca that predates it); execution-host owns that type. */
type WorkerListReply = Omit<WorkerListResult, 'workers'> & {
  workers: WithRunLocation<WorkerListResult['workers'][number]>[]
}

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
  spec_truncated?: boolean
  deps?: string
  parent_id?: string | null
  result?: string | null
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
  'orchestration.gateCreate': { gate: GateSummary }
  'orchestration.gateList': {
    gates: (GateSummary & { question: string; options?: string })[]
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
  'orchestration.runUse': { run: BoundRun; previousCoordinator?: DisplacedCoordinator }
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
  'orchestration.workerList': WorkerListReply
  'orchestration.workerRead': OrchestrationWorkerReadResult | LegacyWorkerReadResult
  'orchestration.workerRelease': WorkerReleaseResult
  'orchestration.workerRetain': WorkerReleaseResult
  'orchestration.workerShow': WorkerShowResult
  'orchestration.workerStart': WorkerStartReceipt
  'orchestration.workerStop': WorkerStopReceipt
  'orchestration.workerTranscript': OrchestrationWorkerTranscriptResult
}
