import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
import type { HarnessRunStatus } from '../../harness/harness-run-types'

export const MIN_AUTOMATION_PARALLEL_RUNS = 1
export const MAX_AUTOMATION_PARALLEL_RUNS = 8
/** The Queue view's stepper stops here; the CLI and RPC accept up to the hard maximum. */
export const AUTOMATION_QUEUE_STEPPER_MAX = 4
export const AUTOMATION_QUEUE_FINISHED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000
export const MAX_AUTOMATION_QUEUE_ITEMS = 200

export type AutomationQueueItemSource = 'resume' | 'todo'

export type AutomationQueueItem = {
  id: string
  /** Short handle the agent and the person recognize, e.g. «OP-46». */
  label: string
  title?: string
  note?: string
  repo?: string
  /** Workspace a `resume` item continues in. */
  worktreeId?: string
  source: AutomationQueueItemSource
  addedAt: number
}

export type AutomationQueueItemInput = Omit<AutomationQueueItem, 'id' | 'addedAt' | 'source'> & {
  source?: AutomationQueueItemSource
}

/** An item `queue next` handed out; kept so running flows can show its title. */
export type AutomationQueueTakenItem = AutomationQueueItem & { takenAt: number }

export type AutomationQueueStepState = 'done' | 'current' | 'todo'

export type AutomationQueueFlowStep = {
  nodeId: string
  title: string
  state: AutomationQueueStepState
  startedAt: number | null
  endedAt: number | null
}

export type AutomationQueueFlowStatus = HarnessRunStatus

export type AutomationQueueFlow = {
  /** Harness run id, or the automation run id for a run that drives no flow. */
  id: string
  kind: 'harness' | 'automation-run'
  status: AutomationQueueFlowStatus
  /** The flow's first start field (e.g. the ticket), else the run title. */
  label: string
  title: string
  flowName: string
  worktreeId: string | null
  workspacePath: string | null
  workspaceName: string | null
  repoName: string | null
  startedAt: number
  endedAt: number | null
  steps: AutomationQueueFlowStep[]
  agent: TuiAgent | null
  /** Latest output lines of the current step. */
  activity: string[]
  error: string | null
}

export type AutomationQueueStatus = {
  automationId: string
  maxParallelRuns: number | null
  nextRunAt: number
  activeCount: number
  running: AutomationQueueFlow[]
  items: AutomationQueueItem[]
  finished: AutomationQueueFlow[]
}

export function isAutomationMaxParallelRuns(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_AUTOMATION_PARALLEL_RUNS &&
    value <= MAX_AUTOMATION_PARALLEL_RUNS
  )
}

/** Null clears the limit, omitted keeps it, and an out-of-range value is never stored. */
export function maxParallelRunsAfterUpdate(
  current: { maxParallelRuns?: number },
  updates: { maxParallelRuns?: number | null }
): number | undefined {
  const next = Object.hasOwn(updates, 'maxParallelRuns')
    ? updates.maxParallelRuns
    : current.maxParallelRuns
  return isAutomationMaxParallelRuns(next) ? next : undefined
}
