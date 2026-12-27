// What a workflow run's tree shows: the host's snapshot read against how the run stands.

import { groupedBy } from '../../collections/grouped-by'
import type { AgentChildWorkView } from '../child-work/agent-status-child-work-view'
import {
  isWorkflowAgentStoppedWithRun,
  type AgentChildWorkWorkflow,
  type AgentChildWorkWorkflowAgent,
  type AgentChildWorkWorkflowCounts
} from '../child-work/agent-status-child-work-workflow'

export const WORKFLOW_RUN_PHASE_AGENT_LIMIT = 5

export type WorkflowRunState = 'running' | 'done' | 'failed' | 'stopped' | 'unknown'
export type WorkflowRunAgentState =
  | 'failed'
  /** Never started before its run ended. */
  | 'not-run'
  | 'running'
  | 'queued'
  | 'stopped'
  | 'unknown'
  | 'done'
export type WorkflowRunPhaseState =
  | 'failed'
  | 'running'
  | 'queued'
  | 'stopped'
  | 'unknown'
  | 'done'
  | 'not-run'

export type WorkflowRunAgent = Omit<AgentChildWorkWorkflowAgent, 'phaseIndex' | 'state'> & {
  state: WorkflowRunAgentState
}

export type WorkflowRunPhase = {
  /** `null` groups the agents a script started outside any phase. */
  index: number | null
  title: string
  state: WorkflowRunPhaseState
  done: number
  total: number
  failed: number
  agents: WorkflowRunAgent[]
  /** The other agents the snapshot carries, shown on request. */
  rest: WorkflowRunAgent[]
  /** Dispatched agents `agents` leaves out, `rest` included. */
  hidden: number
  /** Opened without a press: something is running or failed here. */
  autoOpen: boolean
}

export type WorkflowRunView = {
  state: WorkflowRunState
  /** Counts of dispatched agents; the script's planned total is not known. */
  done: number
  total: number
  failed: number
  /** Working now; the rest of `total` has yet to start or its state is not known. */
  running: number
  phases: WorkflowRunPhase[]
  /** Where a running run stands: its `position`th phase of `count`, with that phase's counts. */
  current?: {
    position: number
    count: number
    index: number
    title: string
    done: number
    total: number
  }
}

const AGENT_ORDER: readonly WorkflowRunAgentState[] = [
  'failed',
  'not-run',
  'running',
  'queued',
  'stopped',
  'unknown',
  'done'
]

function runState(view: AgentChildWorkView): WorkflowRunState {
  if (view.membership !== 'settled') {
    return view.state === 'unverifiable' ? 'unknown' : 'running'
  }
  switch (view.outcome) {
    case 'succeeded':
      return 'done'
    case 'failed':
      return 'failed'
    case 'cancelled':
      return 'stopped'
    case 'unknown':
    case undefined:
      return 'unknown'
  }
}

function stoppedWithRun(agent: AgentChildWorkWorkflowAgent, run: WorkflowRunState): boolean {
  return run === 'stopped' && isWorkflowAgentStoppedWithRun(agent)
}

/** Why a run failed, without the run's own name before it or the script's stack after it. */
export function workflowRunReason(text: string): string {
  const reason = text
    .replace(/^Dynamic workflow "[^"]*" failed:\s*/, '')
    .replace(/^Error:\s*/, '')
    .replace(/(?:\s+at \S+(?: \S+)? ?\([^()]*:\d+:\d+\))+\s*$/, '')
  return reason.trim() ? reason : text
}

/** A recorded ending outranks everything; only work still open reads the run's. */
function agentState(
  agent: AgentChildWorkWorkflowAgent,
  run: WorkflowRunState
): WorkflowRunAgentState {
  if (agent.state === 'failed' || agent.state === 'done') {
    return agent.state
  }
  switch (run) {
    case 'running':
      return agent.state
    // As Claude Desktop reads an ended run: what had started failed, the rest never ran.
    case 'done':
    case 'failed':
      return agent.state === 'running' ? 'failed' : 'not-run'
    case 'stopped':
    case 'unknown':
      return run
  }
}

function runningCount(counts: AgentChildWorkWorkflowCounts): number {
  return counts.total - counts.done - counts.failed - counts.queued
}

function phaseState(
  phase: AgentChildWorkWorkflowCounts & { agents: WorkflowRunAgent[] },
  run: WorkflowRunState
): WorkflowRunPhaseState {
  // Its failures are counted beside it, so work still running keeps saying so.
  if (phase.failed > 0 && (run !== 'running' || runningCount(phase) === 0)) {
    return 'failed'
  }
  if (run !== 'running') {
    const ended = run === 'done' || run === 'failed'
    if (phase.total === 0 || (ended && phase.queued === phase.total)) {
      return 'not-run'
    }
    return phase.done === phase.total || ended ? 'done' : run
  }
  // Counted, not read off the list: a size-bound reader may carry only the failures.
  if (runningCount(phase) > 0) {
    return 'running'
  }
  if (phase.total > 0 && phase.done === phase.total) {
    return 'done'
  }
  return phase.done > 0 ? 'running' : 'queued'
}

function countAgents(agents: AgentChildWorkWorkflowAgent[]): AgentChildWorkWorkflowCounts {
  const count = (state: AgentChildWorkWorkflowAgent['state']) =>
    agents.filter((agent) => agent.state === state).length
  return {
    total: agents.length,
    done: count('done'),
    failed: count('failed'),
    queued: count('queued')
  }
}

/** The last phase with an agent running, else the last one anything was dispatched in. */
function currentPhase(
  phases: AgentChildWorkWorkflow['phases']
): WorkflowRunView['current'] | undefined {
  const running = phases.findLastIndex((phase) => runningCount(phase) > 0)
  const at = running !== -1 ? running : phases.findLastIndex((phase) => phase.total > 0)
  if (at === -1) {
    return undefined
  }
  const { index, title, done, total } = phases[at]
  return { position: at + 1, count: phases.length, index, title, done, total }
}

/** What a collapsed summary counts for one run, the same on every client: its failed agents, at
 *  least one when the run itself failed. A stop is not a failure, though the CLI fails what ran. */
export function workflowRunFailureCount(run: WorkflowRunView): number {
  if (run.state === 'stopped') {
    return 0
  }
  return run.failed || (run.state === 'failed' ? 1 : 0)
}

/** What a summary says of finished work: how many of its agents are done, and its failures while
 *  they are news. Once the user has sent something since, they are the row's to tell. */
export function finishedWorkCounts(
  view: AgentChildWorkView,
  run: WorkflowRunView | null,
  lastSendAt: number | undefined
): { done: number; failed: number; seen: boolean } {
  const seen = lastSendAt !== undefined && (view.settledAt ?? 0) <= lastSendAt
  if (!run) {
    return { done: 1, failed: 0, seen }
  }
  return {
    // A run that dispatched nothing is itself what finished.
    done: run.total === 0 && run.state === 'done' ? 1 : run.done,
    failed: seen ? 0 : workflowRunFailureCount(run),
    seen
  }
}

export function workflowRunView(
  view: AgentChildWorkView,
  /** `unverifiable`: the row can no longer vouch for the run, whatever the record says. */
  options: {
    unverifiable?: boolean
    /** Reader minus host clock, so an agent's elapsed time reads right from another machine. */
    clockOffsetMs?: number
  } = {}
): WorkflowRunView | null {
  const workflow = view.workflow
  if (!workflow) {
    return null
  }
  const state = options.unverifiable ? 'unknown' : runState(view)
  const ended = state === 'done' || state === 'failed'
  const byPhase = groupedBy(workflow.agents, (agent) => agent.phaseIndex)
  const unphased = byPhase.get(undefined) ?? []
  const unphasedCounts = workflow.unphased ?? countAgents(unphased)
  type Group = AgentChildWorkWorkflowCounts & {
    index: number | null
    title: string
    listed: AgentChildWorkWorkflowAgent[]
  }
  const groups: Group[] = [
    ...workflow.phases.map((phase) => ({
      ...phase,
      listed: byPhase.get(phase.index) ?? []
    })),
    ...(unphasedCounts.total > 0
      ? [{ ...unphasedCounts, index: null, title: '', listed: unphased }]
      : [])
  ]
  const phases = groups.map((group): WorkflowRunPhase => {
    const { index, title, total, done, queued, listed } = group
    const agents = listed
      .map(({ phaseIndex: _phaseIndex, ...listedAgent }) => {
        const { error: _error, ...unfailed } = listedAgent
        const agent = stoppedWithRun(listedAgent, state)
          ? { ...unfailed, state: 'running' as const }
          : listedAgent
        return {
          ...agent,
          ...(agent.startedAt !== undefined
            ? { startedAt: agent.startedAt + (options.clockOffsetMs ?? 0) }
            : {}),
          state: agentState(agent, state)
        }
      })
      .sort((a, b) => AGENT_ORDER.indexOf(a.state) - AGENT_ORDER.indexOf(b.state))
    // An older host counts no stops, so only the listed ones are known.
    const stopped =
      state === 'stopped'
        ? (group.stopped ?? listed.filter(isWorkflowAgentStoppedWithRun).length)
        : 0
    // The host counts every agent, so what was still running turns into failures by count.
    const failed = ended ? total - done - queued : group.failed - stopped
    const shown = agents.slice(0, WORKFLOW_RUN_PHASE_AGENT_LIMIT)
    return {
      index,
      title,
      done,
      total,
      failed,
      agents: shown,
      rest: agents.slice(WORKFLOW_RUN_PHASE_AGENT_LIMIT),
      hidden: total - shown.length,
      state: phaseState({ total, done, failed, queued, agents }, state),
      autoOpen: failed > 0 || (state === 'running' && runningCount({ ...group, failed }) > 0)
    }
  })
  const current = state === 'running' ? currentPhase(workflow.phases) : undefined
  return {
    state,
    done: phases.reduce((sum, phase) => sum + phase.done, 0),
    total: phases.reduce((sum, phase) => sum + phase.total, 0),
    failed: phases.reduce((sum, phase) => sum + phase.failed, 0),
    running: state === 'running' ? groups.reduce((sum, group) => sum + runningCount(group), 0) : 0,
    phases,
    ...(current ? { current } : {})
  }
}
