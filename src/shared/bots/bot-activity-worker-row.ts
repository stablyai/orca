// A bot activity row for one worker, and the dot each row draws.
import type { AgentDotState } from '../agent-dot-state'
import { agentRowDotState } from '../agent-row-dot-state'
import { getToneForAutomationRunStatus } from '../automation-last-run'
import type { AutomationRunStatus } from '../automations/history/automation-run'
import type { OrchestrationSessionWorker } from '../orchestration-session-workers'
import {
  botWorkerTool,
  clipActivityTitle,
  recordedWorkerRow
} from './bot-activity-recorded-workers'
import type {
  BotActivityOrigin,
  BotActivityStatus,
  BotWorkerObservation,
  BotWorkerRow
} from './bot-activity-model'

export function workerRow(
  worker: BotWorkerObservation,
  origin: BotActivityOrigin,
  recorded: OrchestrationSessionWorker | null
): BotWorkerRow {
  const { orchestration, entry } = worker
  if (recorded) {
    const row = recordedWorkerRow(recorded, origin, worker.paneKey)
    // The record has no tool; the pane's own status does.
    return { ...row, ...botWorkerTool(entry, row.dot) }
  }
  const dot: AgentDotState =
    orchestration.dispatchStatus === 'completed'
      ? 'done'
      : orchestration.dispatchStatus === 'failed' ||
          orchestration.dispatchStatus === 'circuit_broken'
        ? 'failed'
        : entry
          ? agentRowDotState(entry.state, entry.workingMode)
          : 'working'
  return {
    kind: 'worker',
    key: `worker:${orchestration.dispatchId}`,
    dispatchId: orchestration.dispatchId,
    title: clipActivityTitle(
      orchestration.taskTitle || orchestration.displayName || entry?.prompt || ''
    ),
    dot,
    origin,
    paneKey: worker.paneKey,
    workspaceId: worker.worktreeId,
    at: entry?.stateStartedAt ?? 0,
    worker: null,
    ...botWorkerTool(entry, dot)
  }
}

export function sessionDot(entry: BotActivityStatus | null): AgentDotState | null {
  return entry ? agentRowDotState(entry.state, entry.workingMode) : null
}

/** The dot a run's own status draws, for a run row without a chat status to show. */
export function automationRunDot(status: AutomationRunStatus): AgentDotState {
  switch (getToneForAutomationRunStatus(status)) {
    case 'running':
      return 'working'
    case 'succeeded':
      return 'done'
    case 'failed':
      return 'failed'
    case 'skipped':
    case 'never':
    case 'unknown':
      return 'idle'
  }
}

/** Still going, or waiting on someone: everything else is finished. */
export function isLive(dot: AgentDotState): boolean {
  return dot === 'working' || dot === 'monitoring' || dot === 'blocked' || dot === 'waiting'
}
