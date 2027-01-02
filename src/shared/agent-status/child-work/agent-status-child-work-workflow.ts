// A workflow run's phases and agents, carried on its child-work record and views. Renderer-safe.

import { isPlainRecord } from '../../validation/plain-record'
import { hasOnlyKeys } from '../contracts/agent-status-record-keys'
import { isChildWorkText } from './agent-status-child-work-value-guards'
import { isNonNegativeSafeInteger } from '../../validation/non-negative-safe-integer'

export const AGENT_CHILD_WORK_WORKFLOW_ENTRY_MAX = 200
export const AGENT_CHILD_WORK_WORKFLOW_TEXT_MAX_LENGTH = 80
export const AGENT_CHILD_WORK_WORKFLOW_ERROR_MAX_LENGTH = 300

const AGENT_STATES = ['queued', 'running', 'done', 'failed'] as const

export type AgentChildWorkWorkflowAgentState = (typeof AGENT_STATES)[number]

/** Names the agent's transcript file, so nothing that could leave its folder passes. */
const AGENT_ID = /^[A-Za-z0-9_-]{1,128}$/

export function isAgentChildWorkWorkflowAgentId(value: unknown): value is string {
  return typeof value === 'string' && AGENT_ID.test(value)
}

export type AgentChildWorkWorkflowAgent = {
  index: number
  label: string
  phaseIndex?: number
  state: AgentChildWorkWorkflowAgentState
  /** Opens its transcript; absent until it starts. */
  agentId?: string
  model?: string
  /** The tool it ran last and what that call said it does; only while it runs. */
  toolName?: string
  activity?: string
  tokens?: number
  toolCalls?: number
  /** Epoch ms on the host's clock. */
  startedAt?: number
  /** Set once it ends. */
  durationMs?: number
  /** One line, only for a failed agent. */
  error?: string
}

/** Claude fails what was running when its run is stopped, and says so only in the error. */
export function isWorkflowAgentStoppedWithRun(
  agent: Pick<AgentChildWorkWorkflowAgent, 'state' | 'error'>
): boolean {
  return (
    agent.state === 'failed' &&
    agent.error?.startsWith('Stopped because the workflow was stopped') === true
  )
}

/** Counts cover every dispatched agent, including those the capped agent list leaves out. */
export type AgentChildWorkWorkflowCounts = {
  total: number
  done: number
  failed: number
  /** Not started yet. */
  queued: number
  /** Failures the run's own stop caused, listed or not; left out at none. */
  stopped?: number
}

export type AgentChildWorkWorkflowPhase = AgentChildWorkWorkflowCounts & {
  index: number
  /** Empty when the CLI gave none; the reader names the phase by its index. */
  title: string
}

export type AgentChildWorkWorkflow = {
  phases: AgentChildWorkWorkflowPhase[]
  agents: AgentChildWorkWorkflowAgent[]
  /** Agents outside every phase. */
  unphased?: AgentChildWorkWorkflowCounts
}

function isLabel(value: unknown): value is string {
  return isChildWorkText(value, AGENT_CHILD_WORK_WORKFLOW_TEXT_MAX_LENGTH)
}

const COUNT_KEYS = ['total', 'done', 'failed'] as const
const OPTIONAL_COUNT_KEYS = ['queued', 'stopped'] as const

function decodeCounts(value: unknown): AgentChildWorkWorkflowCounts | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const { total, done, failed, queued, stopped } = value
  return isNonNegativeSafeInteger(total) &&
    isNonNegativeSafeInteger(done) &&
    isNonNegativeSafeInteger(failed)
    ? {
        total,
        done,
        failed,
        queued: isNonNegativeSafeInteger(queued) ? queued : 0,
        ...(isNonNegativeSafeInteger(stopped) ? { stopped } : {})
      }
    : null
}

function decodePhase(value: unknown): AgentChildWorkWorkflowPhase | null {
  const counts = decodeCounts(value)
  return counts &&
    isPlainRecord(value) &&
    isNonNegativeSafeInteger(value.index) &&
    typeof value.title === 'string'
    ? { index: value.index, title: value.title, ...counts }
    : null
}

function areStrictCounts(value: Record<string, unknown>): boolean {
  return OPTIONAL_COUNT_KEYS.every(
    (key) => value[key] === undefined || isNonNegativeSafeInteger(value[key])
  )
}

function decodeAgent(value: unknown): AgentChildWorkWorkflowAgent | null {
  if (
    !isPlainRecord(value) ||
    !isNonNegativeSafeInteger(value.index) ||
    typeof value.label !== 'string'
  ) {
    return null
  }
  return {
    index: value.index,
    label: value.label,
    ...(isNonNegativeSafeInteger(value.phaseIndex) ? { phaseIndex: value.phaseIndex } : {}),
    // A state from a newer host asserts nothing, like an agent that has not started.
    state: AGENT_STATES.find((state) => state === value.state) ?? 'queued',
    ...agentChildWorkWorkflowAgentFacts(value),
    ...(typeof value.error === 'string' && value.error ? { error: value.error } : {})
  }
}

const AGENT_TEXT_KEYS = ['model', 'toolName', 'activity'] as const
const AGENT_COUNT_KEYS = ['tokens', 'toolCalls', 'startedAt', 'durationMs'] as const

type AgentFacts = Pick<
  AgentChildWorkWorkflowAgent,
  'agentId' | (typeof AGENT_TEXT_KEYS)[number] | (typeof AGENT_COUNT_KEYS)[number]
>

/** What an agent's own record says of it beyond its state; a malformed fact is left out. */
export function agentChildWorkWorkflowAgentFacts(value: Record<string, unknown>): AgentFacts {
  const facts: AgentFacts = {}
  if (isAgentChildWorkWorkflowAgentId(value.agentId)) {
    facts.agentId = value.agentId
  }
  for (const key of AGENT_TEXT_KEYS) {
    const text = value[key]
    if (isLabel(text)) {
      facts[key] = text
    }
  }
  for (const key of AGENT_COUNT_KEYS) {
    const count = value[key]
    if (isNonNegativeSafeInteger(count)) {
      facts[key] = count
    }
  }
  return facts
}

function areStrictAgentFacts(value: Record<string, unknown>): boolean {
  const facts = agentChildWorkWorkflowAgentFacts(value)
  return AGENT_FACT_KEYS.every((key) => value[key] === undefined || facts[key] !== undefined)
}

const AGENT_FACT_KEYS = ['agentId', ...AGENT_TEXT_KEYS, ...AGENT_COUNT_KEYS] as const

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
  if (!isPlainRecord(value)) {
    return undefined
  }
  const unphased = decodeCounts(value.unphased)
  return {
    phases: decodeEntries(value.phases, decodePhase),
    agents: decodeEntries(value.agents, decodeAgent),
    ...(unphased ? { unphased } : {})
  }
}

function isStrictUnphased(value: unknown): boolean {
  return (
    isPlainRecord(value) &&
    hasOnlyKeys(value, COUNT_KEYS, OPTIONAL_COUNT_KEYS) &&
    areStrictCounts(value) &&
    decodeCounts(value) !== null
  )
}

function isStrictPhase(phase: unknown): boolean {
  return (
    isPlainRecord(phase) &&
    hasOnlyKeys(phase, ['index', 'title', ...COUNT_KEYS], OPTIONAL_COUNT_KEYS) &&
    areStrictCounts(phase) &&
    (phase.title === '' || isLabel(phase.title))
  )
}

function isStrictAgent(agent: unknown): boolean {
  return (
    isPlainRecord(agent) &&
    hasOnlyKeys(agent, ['index', 'label', 'state'], ['phaseIndex', 'error', ...AGENT_FACT_KEYS]) &&
    areStrictAgentFacts(agent) &&
    (agent.error === undefined ||
      isChildWorkText(agent.error, AGENT_CHILD_WORK_WORKFLOW_ERROR_MAX_LENGTH)) &&
    isLabel(agent.label) &&
    (agent.phaseIndex === undefined || isNonNegativeSafeInteger(agent.phaseIndex)) &&
    AGENT_STATES.some((state) => state === agent.state)
  )
}

// A stored snapshot is re-admitted with every frame of its run; it is replaced, never edited.
const passed = new WeakMap<object, AgentChildWorkWorkflow>()

/** Strict host-store gate: null on anything a writer should not have produced. */
export function parseAgentChildWorkWorkflow(value: unknown): AgentChildWorkWorkflow | null {
  const known = typeof value === 'object' && value !== null ? passed.get(value) : undefined
  if (known) {
    return known
  }
  if (
    !isPlainRecord(value) ||
    !hasOnlyKeys(value, ['phases', 'agents'], ['unphased']) ||
    (value.unphased !== undefined && !isStrictUnphased(value.unphased)) ||
    !Array.isArray(value.phases) ||
    !Array.isArray(value.agents) ||
    value.phases.length > AGENT_CHILD_WORK_WORKFLOW_ENTRY_MAX ||
    value.agents.length > AGENT_CHILD_WORK_WORKFLOW_ENTRY_MAX
  ) {
    return null
  }
  const phasesValid = value.phases.every((phase) => isStrictPhase(phase))
  const agentsValid = value.agents.every((agent) => isStrictAgent(agent))
  const decoded = phasesValid && agentsValid ? decodeAgentChildWorkWorkflow(value) : undefined
  if (
    decoded?.phases.length !== value.phases.length ||
    decoded.agents.length !== value.agents.length
  ) {
    return null
  }
  passed.set(decoded, decoded)
  return decoded
}

function countsEqual(
  a: AgentChildWorkWorkflowCounts | undefined,
  b: AgentChildWorkWorkflowCounts | undefined
): boolean {
  return (
    a?.total === b?.total &&
    a?.done === b?.done &&
    a?.failed === b?.failed &&
    a?.queued === b?.queued &&
    a?.stopped === b?.stopped
  )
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
    countsEqual(a.unphased, b.unphased) &&
    a.phases.every((phase, at) => {
      const other = b.phases[at]
      return phase.index === other.index && phase.title === other.title && countsEqual(phase, other)
    }) &&
    a.agents.every((agent, at) => {
      const other = b.agents[at]
      return (
        agent.index === other.index &&
        agent.label === other.label &&
        agent.phaseIndex === other.phaseIndex &&
        agent.state === other.state &&
        agent.error === other.error &&
        AGENT_FACT_KEYS.every((key) => agent[key] === other[key])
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
 *  running ones first. The counts keep counting every agent. An older host counts no agents outside
 *  a phase, so those then stay, being counted from the list itself. */
export function trimAgentChildWorkWorkflowAgents<T extends { workflow?: AgentChildWorkWorkflow }>(
  views: T[],
  { perPhase }: { perPhase: number }
): T[] {
  const order: readonly AgentChildWorkWorkflowAgentState[] = ['running', 'queued', 'done']
  const trimmed = views.map((view) => {
    if (!view.workflow) {
      return view
    }
    const counted = view.workflow.unphased !== undefined
    const listed = new Map<number | undefined, number>()
    const kept = new Set(
      [...view.workflow.agents]
        .sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state))
        .filter((agent) => {
          if ((agent.phaseIndex === undefined && !counted) || agent.state === 'failed') {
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
