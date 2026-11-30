// Share hook-child snapshot normalization/equality so status stores can reuse unchanged arrays.

import {
  AGENT_MODEL_MAX_LENGTH,
  AGENT_STATUS_TOOL_INPUT_MAX_LENGTH,
  AGENT_TYPE_MAX_LENGTH,
  normalizeOptionalField
} from './agent-status-field-normalization'

export type AgentSubagentState = 'working' | 'blocked' | 'waiting' | 'idle' | 'unverifiable'

/** Live in-process provider child shown as an indented row without its own PTY. */
export type AgentSubagentSnapshot = {
  /** Provider-assigned lifecycle id. */
  id: string
  agentType?: string
  /** Provider model used by this child, when exposed by its lifecycle event. */
  model?: string
  description?: string
  state: AgentSubagentState
  /** Timestamp (ms) when this subagent was first observed. */
  startedAt: number
}

export const AGENT_SUBAGENT_ID_MAX_LENGTH = 64
/** Bounds per-pane legacy subagent snapshots without truncating realistic live child rosters. */
export const AGENT_SUBAGENTS_MAX = 64

function normalizeSubagentSnapshot(
  value: unknown,
  allowFutureState: boolean
): AgentSubagentSnapshot | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const obj = Object.fromEntries(Object.entries(value))
  if (typeof obj.id !== 'string') {
    return null
  }
  const id = obj.id.trim()
  if (id.length === 0 || id.length > AGENT_SUBAGENT_ID_MAX_LENGTH) {
    return null
  }
  const state = ['working', 'blocked', 'waiting', 'idle', 'unverifiable'] as const
  const knownState = state.find((candidate) => candidate === obj.state)
  if (!knownState && (!allowFutureState || typeof obj.state !== 'string')) {
    return null
  }
  return {
    id,
    state: knownState ?? 'unverifiable',
    startedAt:
      typeof obj.startedAt === 'number' && Number.isFinite(obj.startedAt) ? obj.startedAt : 0,
    agentType: normalizeOptionalField(obj.agentType, AGENT_TYPE_MAX_LENGTH),
    model: normalizeOptionalField(obj.model, AGENT_MODEL_MAX_LENGTH),
    description: normalizeOptionalField(obj.description, AGENT_STATUS_TOOL_INPUT_MAX_LENGTH)
  }
}

export function normalizeAgentSubagentsField(value: unknown): AgentSubagentSnapshot[] | undefined {
  return readAgentSubagents(value, false, AGENT_SUBAGENTS_MAX)
}

/** Authoritative lifecycle ingestion keeps every live child so endings/failures are never lost. */
export function normalizeAuthoritativeAgentSubagents(
  value: unknown
): AgentSubagentSnapshot[] | undefined {
  return readAgentSubagents(value, false, Number.POSITIVE_INFINITY)
}

/** Published snapshots tolerate future state words; producer admission remains strict. */
export function decodeAgentSubagentsField(value: unknown): AgentSubagentSnapshot[] | undefined {
  return readAgentSubagents(value, true, AGENT_SUBAGENTS_MAX)
}

function readAgentSubagents(
  value: unknown,
  allowFutureState: boolean,
  maxCount: number
): AgentSubagentSnapshot[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined
  }
  const normalized: AgentSubagentSnapshot[] = []
  const limit = Math.min(value.length, maxCount)
  for (let i = 0; i < limit; i++) {
    const snapshot = normalizeSubagentSnapshot(value[i], allowFutureState)
    if (snapshot) {
      normalized.push(snapshot)
    }
  }
  return normalized.length > 0 ? normalized : undefined
}

/** Reuse unchanged list references to skip store fanout. */
export function agentSubagentsEqual(
  a: AgentSubagentSnapshot[] | undefined,
  b: AgentSubagentSnapshot[] | undefined
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b || a.length !== b.length) {
    return !a && !b
  }
  for (let i = 0; i < a.length; i++) {
    const x = a[i]
    const y = b[i]
    if (
      x.id !== y.id ||
      x.state !== y.state ||
      x.startedAt !== y.startedAt ||
      x.agentType !== y.agentType ||
      x.model !== y.model ||
      x.description !== y.description
    ) {
      return false
    }
  }
  return true
}
