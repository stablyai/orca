// Share desktop/mobile grouping and state policy over wire rosters; each surface supplies its own translation function.

import type {
  AgentSessionBackgroundTask,
  AgentSessionBackgroundTaskRunState
} from '../../../agent-session/background-tasks/agent-session-background-task-wire'
import type { BackgroundTaskSay } from './background-task-copy'
import {
  buildAgentChildRowModels,
  buildLegacyTaskRowModels,
  type AgentChildRowContext,
  type AgentChildRowModel
} from '../agent-child-row-model'
import { usableAgentChildLabel } from '../agent-child-row-name'
import { agentChildRunStateFor } from '../../child-work/agent-status-child-work-display'
import type { AgentChildWorkView } from '../../child-work/agent-status-child-work-view'

type TaskKind = AgentSessionBackgroundTask['kind']
type RunState = AgentSessionBackgroundTaskRunState

type BackgroundRosterTask = {
  /** What the row shows, decided by the same model the sidebar's child rows use. */
  row: AgentChildRowModel
  /** The row's display state in the header's vocabulary. */
  state: RunState
}

export type BackgroundTaskGroup = { kind: TaskKind; tasks: BackgroundRosterTask[] }

/** Fixed presentation order; groups render only when non-empty. */
const KIND_ORDER: readonly TaskKind[] = ['agent', 'command', 'monitor', 'workflow', 'unknown']

function backgroundTaskKindLabel(kind: TaskKind, say: BackgroundTaskSay): string {
  switch (kind) {
    case 'agent':
      return say('agent')
    case 'workflow':
      return say('workflow')
    case 'command':
      return say('command')
    case 'monitor':
      return say('monitor')
    case 'unknown':
      return say('task')
  }
}

/** Fall back through nonblank/nonplaceholder description, name and kind so rows always have a label. */
export function resolveBackgroundTaskName(
  task: AgentSessionBackgroundTask,
  say: BackgroundTaskSay
): string {
  return (
    usableAgentChildLabel(task.description) ??
    usableAgentChildLabel(task.name) ??
    backgroundTaskKindLabel(task.kind, say)
  )
}

/** Stable-sort first-seen then id, so a live update never reshuffles surviving rows. */
function groupRosterEntries(entries: BackgroundRosterTask[]): BackgroundTaskGroup[] {
  entries.sort((left, right) => {
    const startDelta = left.row.firstObservedAt - right.row.firstObservedAt
    return startDelta !== 0 ? startDelta : left.row.id < right.row.id ? -1 : 1
  })
  return KIND_ORDER.map((kind) => ({
    kind,
    tasks: entries.filter((entry) => entry.row.kind === kind)
  })).filter((group) => group.tasks.length > 0)
}

function rosterEntries(rows: readonly AgentChildRowModel[]): BackgroundTaskGroup[] {
  return groupRosterEntries(
    rows.map((row) => ({ row, state: agentChildRunStateFor(row.displayState) }))
  )
}

/** Kind groups from a host that publishes only the task roster, live and settled merged. */
export function buildBackgroundTaskGroups(
  tasks: readonly AgentSessionBackgroundTask[],
  settledTasks: readonly AgentSessionBackgroundTask[],
  say: BackgroundTaskSay
): BackgroundTaskGroup[] {
  // An old host's unlabeled row keeps the kind label it always showed; a view row reads its state.
  return rosterEntries(
    buildLegacyTaskRowModels(tasks, settledTasks).map((row) =>
      row.name ? row : { ...row, name: backgroundTaskKindLabel(row.kind, say) }
    )
  )
}

// Until a caller passes the session's parent-row context, every live claim stands as reported.
const REPORTED_ROW_CONTEXT: AgentChildRowContext = {
  parentEvidenceFresh: true,
  transportObservation: 'live',
  parentObservedAt: 0,
  hostClockOffsetMs: 0
}

/** Use the sidebar's parent context for the same verdict. Group lead work first and nest owned work under its child instead of counting it twice. */
export function buildBackgroundTaskGroupsFromViews(
  views: readonly AgentChildWorkView[],
  context: AgentChildRowContext = REPORTED_ROW_CONTEXT
): BackgroundTaskGroup[] {
  return rosterEntries(buildAgentChildRowModels(views, context))
}

export function backgroundTaskStateWord(state: RunState, say: BackgroundTaskSay): string {
  switch (state) {
    case 'working':
      return say('stateWorking')
    case 'monitoring':
      return say('stateMonitoring')
    case 'waiting':
      return say('stateWaiting')
    case 'blocked':
      return say('stateBlocked')
    case 'done':
      return say('stateDone')
    case 'idle':
      return say('stateIdle')
    case 'unverifiable':
      return say('stateUnverifiable')
  }
}

/** The reason line for an attention state, per the signed-off mock. */
export function backgroundTaskStateReason(state: RunState, say: BackgroundTaskSay): string | null {
  switch (state) {
    case 'waiting':
      return say('reasonWaiting')
    case 'blocked':
      return say('reasonBlocked')
    case 'working':
    case 'monitoring':
    case 'done':
    case 'idle':
    case 'unverifiable':
      // `unverifiable`'s state word already says it.
      return null
  }
}

export function backgroundTaskGroupLabel(kind: TaskKind, say: BackgroundTaskSay): string {
  switch (kind) {
    case 'agent':
      return say('groupAgents')
    case 'command':
      return say('groupShell')
    case 'monitor':
      return say('groupMonitors')
    case 'workflow':
      return say('groupWorkflows')
    case 'unknown':
      return say('groupTasks')
  }
}

/** Only explicit false withholds Stop for compatibility; unsupported targets otherwise silently resolve to an empty cancellation list. */
export function backgroundTaskRowStopId(
  row: AgentChildRowModel,
  supportsTaskStop: boolean
): string | null {
  return !row.settled && supportsTaskStop && row.canStop ? (row.providerId ?? null) : null
}
