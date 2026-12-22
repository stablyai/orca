// A workflow run's phases and agents, carried on its child-work record and views. Renderer-safe.

import { hasOnlyKeys, isChildWorkText, isRecord } from './agent-status-child-work-value-guards'

export const AGENT_CHILD_WORK_WORKFLOW_ENTRY_MAX = 200
export const AGENT_CHILD_WORK_WORKFLOW_TEXT_MAX_LENGTH = 80
export const AGENT_CHILD_WORK_WORKFLOW_ERROR_MAX_LENGTH = 160

const AGENT_STATES = ['queued', 'running', 'done', 'failed'] as const

export type AgentChildWorkWorkflowAgentState = (typeof AGENT_STATES)[number]

export type AgentChildWorkWorkflowAgent = {
  index: number
  label: string
  phaseIndex?: number
  state: AgentChildWorkWorkflowAgentState
  /** One line, only for a failed agent. */
  error?: string
}

/** Counts cover every dispatched agent, including those the capped agent list leaves out. */
export type AgentChildWorkWorkflowPhase = {
  index: number
  title: string
  total: number
  done: number
  failed: number
}

export type AgentChildWorkWorkflow = {
  phases: AgentChildWorkWorkflowPhase[]
  agents: AgentChildWorkWorkflowAgent[]
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isLabel(value: unknown): value is string {
  return isChildWorkText(value, AGENT_CHILD_WORK_WORKFLOW_TEXT_MAX_LENGTH)
}

function decodePhase(value: unknown): AgentChildWorkWorkflowPhase | null {
  if (!isRecord(value)) {
    return null
  }
  const { index, title, total, done, failed } = value
  return isCount(index) &&
    typeof title === 'string' &&
    isCount(total) &&
    isCount(done) &&
    isCount(failed)
    ? { index, title, total, done, failed }
    : null
}

function decodeAgent(value: unknown): AgentChildWorkWorkflowAgent | null {
  if (!isRecord(value) || !isCount(value.index) || typeof value.label !== 'string') {
    return null
  }
  return {
    index: value.index,
    label: value.label,
    ...(isCount(value.phaseIndex) ? { phaseIndex: value.phaseIndex } : {}),
    // A state from a newer host asserts nothing, like an agent that has not started.
    state: AGENT_STATES.find((state) => state === value.state) ?? 'queued',
    ...(typeof value.error === 'string' && value.error ? { error: value.error } : {})
  }
}

function decodeEntries<T>(value: unknown, decode: (entry: unknown) => T | null): T[] {
  return Array.isArray(value)
    ? value.flatMap((entry) => {
        const decoded = decode(entry)
        return decoded ? [decoded] : []
      })
    : []
}

/** Permissive decode for foreign views: unknown keys and malformed entries are dropped. */
export function decodeAgentChildWorkWorkflow(value: unknown): AgentChildWorkWorkflow | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  return {
    phases: decodeEntries(value.phases, decodePhase),
    agents: decodeEntries(value.agents, decodeAgent)
  }
}

/** Strict host-store gate: null on anything a writer should not have produced. */
export function parseAgentChildWorkWorkflow(value: unknown): AgentChildWorkWorkflow | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ['phases', 'agents']) ||
    !Array.isArray(value.phases) ||
    !Array.isArray(value.agents) ||
    value.phases.length > AGENT_CHILD_WORK_WORKFLOW_ENTRY_MAX ||
    value.agents.length > AGENT_CHILD_WORK_WORKFLOW_ENTRY_MAX
  ) {
    return null
  }
  const phasesValid = value.phases.every(
    (phase) =>
      isRecord(phase) &&
      hasOnlyKeys(phase, ['index', 'title', 'total', 'done', 'failed']) &&
      isLabel(phase.title)
  )
  const agentsValid = value.agents.every(
    (agent) =>
      isRecord(agent) &&
      hasOnlyKeys(agent, ['index', 'label', 'state'], ['phaseIndex', 'error']) &&
      (agent.error === undefined ||
        isChildWorkText(agent.error, AGENT_CHILD_WORK_WORKFLOW_ERROR_MAX_LENGTH)) &&
      isLabel(agent.label) &&
      (agent.phaseIndex === undefined || isCount(agent.phaseIndex)) &&
      AGENT_STATES.some((state) => state === agent.state)
  )
  const decoded = phasesValid && agentsValid ? decodeAgentChildWorkWorkflow(value) : undefined
  return decoded &&
    decoded.phases.length === value.phases.length &&
    decoded.agents.length === value.agents.length
    ? decoded
    : null
}

export function agentChildWorkWorkflowsEqual(
  a: AgentChildWorkWorkflow | undefined,
  b: AgentChildWorkWorkflow | undefined
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b || a.phases.length !== b.phases.length || a.agents.length !== b.agents.length) {
    return false
  }
  return (
    a.phases.every((phase, at) => {
      const other = b.phases[at]
      return (
        phase.index === other.index &&
        phase.title === other.title &&
        phase.total === other.total &&
        phase.done === other.done &&
        phase.failed === other.failed
      )
    }) &&
    a.agents.every((agent, at) => {
      const other = b.agents[at]
      return (
        agent.index === other.index &&
        agent.label === other.label &&
        agent.phaseIndex === other.phaseIndex &&
        agent.state === other.state &&
        agent.error === other.error
      )
    })
  )
}

/** For readers that never show the tree; the same array comes back when there is nothing to drop. */
export function withoutAgentChildWorkWorkflows<T extends { workflow?: AgentChildWorkWorkflow }>(
  views: T[]
): T[] {
  return views.some((view) => view.workflow !== undefined)
    ? views.map((view) => {
        const copy = { ...view }
        delete copy.workflow
        return copy
      })
    : views
}

/** For size-bound readers: every failed agent, and at most `perPhase` others in each phase, the
 *  running ones first. Phase counts keep counting every agent; agents outside a phase stay, being
 *  counted from the list itself. */
export function trimAgentChildWorkWorkflowAgents<T extends { workflow?: AgentChildWorkWorkflow }>(
  views: T[],
  { perPhase }: { perPhase: number }
): T[] {
  const order: readonly AgentChildWorkWorkflowAgentState[] = ['running', 'queued', 'done']
  const trimmed = views.map((view) => {
    if (!view.workflow) {
      return view
    }
    const listed = new Map<number, number>()
    const kept = new Set(
      [...view.workflow.agents]
        .sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state))
        .filter((agent) => {
          if (agent.phaseIndex === undefined || agent.state === 'failed') {
            return true
          }
          const count = listed.get(agent.phaseIndex) ?? 0
          if (count >= perPhase) {
            return false
          }
          listed.set(agent.phaseIndex, count + 1)
          return true
        })
    )
    return kept.size === view.workflow.agents.length
      ? view
      : {
          ...view,
          workflow: {
            ...view.workflow,
            agents: view.workflow.agents.filter((agent) => kept.has(agent))
          }
        }
  })
  return trimmed.every((view, at) => view === views[at]) ? views : trimmed
}
