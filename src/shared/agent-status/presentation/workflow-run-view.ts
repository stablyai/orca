// What a workflow run's tree shows: the host's snapshot read against how the run stands.

import type { AgentChildWorkView } from '../child-work/agent-status-child-work-view'
import type { AgentChildWorkWorkflowAgent } from '../child-work/agent-status-child-work-workflow'

export const WORKFLOW_RUN_PHASE_AGENT_LIMIT = 5

export type WorkflowRunState = 'running' | 'done' | 'failed' | 'stopped' | 'unknown'
export type WorkflowRunAgentState = 'failed' | 'running' | 'queued' | 'stopped' | 'unknown' | 'done'
export type WorkflowRunPhaseState =
  | 'failed'
  | 'running'
  | 'queued'
  | 'stopped'
  | 'unknown'
  | 'done'
  | 'not-run'

export type WorkflowRunAgent = {
  index: number
  label: string
  state: WorkflowRunAgentState
  error?: string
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
  /** Dispatched agents the list leaves out. */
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
  phases: WorkflowRunPhase[]
}

const AGENT_ORDER: readonly WorkflowRunAgentState[] = [
  'failed',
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
    // A completed run with work left over never finished it, as Claude Desktop reads it.
    case 'done':
    case 'failed':
      return 'failed'
    case 'stopped':
    case 'unknown':
      return run
  }
}

function phaseState(
  phase: Pick<WorkflowRunPhase, 'done' | 'total' | 'failed' | 'agents'>,
  run: WorkflowRunState
): WorkflowRunPhaseState {
  if (phase.failed > 0) {
    return 'failed'
  }
  if (run !== 'running') {
    if (phase.total === 0) {
      return 'not-run'
    }
    return phase.done === phase.total || run === 'done' || run === 'failed' ? 'done' : run
  }
  if (phase.agents.some((agent) => agent.state === 'running')) {
    return 'running'
  }
  if (phase.total > 0 && phase.done === phase.total) {
    return 'done'
  }
  return phase.done > 0 ? 'running' : 'queued'
}

export function workflowRunView(view: AgentChildWorkView): WorkflowRunView | null {
  const workflow = view.workflow
  if (!workflow) {
    return null
  }
  const state = runState(view)
  const unphased = workflow.agents.filter((agent) => agent.phaseIndex === undefined)
  const groups = [
    ...workflow.phases.map((phase) => ({
      ...phase,
      listed: workflow.agents.filter((agent) => agent.phaseIndex === phase.index)
    })),
    ...(unphased.length > 0
      ? [
          {
            index: null,
            title: '',
            total: unphased.length,
            done: unphased.filter((agent) => agent.state === 'done').length,
            failed: unphased.filter((agent) => agent.state === 'failed').length,
            listed: unphased
          }
        ]
      : [])
  ]
  const phases = groups.map(({ index, title, total, done, failed, listed }): WorkflowRunPhase => {
    const agents = listed
      .map((agent) => ({
        index: agent.index,
        label: agent.label,
        state: agentState(agent, state),
        ...(agent.error ? { error: agent.error } : {})
      }))
      .sort((a, b) => AGENT_ORDER.indexOf(a.state) - AGENT_ORDER.indexOf(b.state))
    // The host counts every agent, so what is still open turns into failures by count, not by list.
    const phase = {
      done,
      total,
      failed: state === 'done' || state === 'failed' ? total - done : failed,
      agents: agents.slice(0, WORKFLOW_RUN_PHASE_AGENT_LIMIT)
    }
    return {
      index,
      title,
      ...phase,
      state: phaseState({ ...phase, agents }, state),
      hidden: total - phase.agents.length,
      autoOpen:
        phase.failed > 0 || agents.some((agent) => agent.state === 'running' && state === 'running')
    }
  })
  return {
    state,
    done: phases.reduce((sum, phase) => sum + phase.done, 0),
    total: phases.reduce((sum, phase) => sum + phase.total, 0),
    failed: phases.reduce((sum, phase) => sum + phase.failed, 0),
    phases
  }
}
