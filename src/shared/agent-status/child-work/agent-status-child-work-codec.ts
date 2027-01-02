import {
  AGENT_CHILD_WORK_DESCRIPTION_MAX_LENGTH,
  AGENT_CHILD_WORK_INVOCATION_HISTORY_MAX,
  AGENT_CHILD_WORK_KINDS,
  AGENT_CHILD_WORK_LABEL_MAX_LENGTH,
  AGENT_CHILD_WORK_MEMBERSHIPS,
  AGENT_CHILD_WORK_OUTCOMES,
  AGENT_CHILD_WORK_STATES,
  agentChildWorkFencesEqual,
  type AgentChildWorkInput,
  type AgentChildWorkInvocationFence,
  type AgentChildWorkInvocationHistory,
  type AgentChildWorkKind,
  type AgentChildWorkMembership,
  type AgentChildWorkOutcome,
  type AgentChildWorkProviderTiming,
  type AgentChildWorkProvenance,
  type AgentChildWorkRecord,
  type AgentChildWorkState
} from './agent-status-child-work'
import { parseAgentStatusSubject } from '../contracts/agent-status-subject'
import {
  isBoundedString,
  isChildWorkText,
  isChildWorkTokenCount,
  isTimestamp
} from './agent-status-child-work-value-guards'
import { parseAgentChildWorkActivityFields } from './agent-status-child-work-activity-codec'
import { isAgentChildWorkLifecycleLegal } from './agent-status-child-work-legality'
import { parseAgentChildWorkWorkflow } from './agent-status-child-work-workflow'
import { isPlainRecord } from '../../validation/plain-record'
import { hasOnlyKeys } from '../contracts/agent-status-record-keys'
import { isNonNegativeSafeInteger } from '../../validation/non-negative-safe-integer'

const CHILD_WORK_KIND_SET: ReadonlySet<string> = new Set(AGENT_CHILD_WORK_KINDS)
const CHILD_WORK_STATE_SET: ReadonlySet<string> = new Set(AGENT_CHILD_WORK_STATES)
const CHILD_WORK_MEMBERSHIP_SET: ReadonlySet<string> = new Set(AGENT_CHILD_WORK_MEMBERSHIPS)
const CHILD_WORK_OUTCOME_SET: ReadonlySet<string> = new Set(AGENT_CHILD_WORK_OUTCOMES)

function isKind(value: unknown): value is AgentChildWorkKind {
  return typeof value === 'string' && CHILD_WORK_KIND_SET.has(value)
}

function isState(value: unknown): value is AgentChildWorkState {
  return typeof value === 'string' && CHILD_WORK_STATE_SET.has(value)
}

function isMembership(value: unknown): value is AgentChildWorkMembership {
  return typeof value === 'string' && CHILD_WORK_MEMBERSHIP_SET.has(value)
}

function isOutcome(value: unknown): value is AgentChildWorkOutcome {
  return typeof value === 'string' && CHILD_WORK_OUTCOME_SET.has(value)
}

export function parseAgentChildWorkInvocationFence(
  value: unknown
): AgentChildWorkInvocationFence | null {
  if (
    !isPlainRecord(value) ||
    !hasOnlyKeys(value, ['invocationId', 'generation']) ||
    !isBoundedString(value.invocationId) ||
    !isNonNegativeSafeInteger(value.generation)
  ) {
    return null
  }
  return { invocationId: value.invocationId, generation: value.generation }
}

export function parseAgentChildWorkProviderTiming(
  value: unknown
): AgentChildWorkProviderTiming | null {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, [], ['startedAt', 'completedAt'])) {
    return null
  }
  if (
    (value.startedAt !== undefined && !isTimestamp(value.startedAt)) ||
    (value.completedAt !== undefined && !isTimestamp(value.completedAt))
  ) {
    return null
  }
  return {
    ...(isTimestamp(value.startedAt) ? { startedAt: value.startedAt } : {}),
    ...(isTimestamp(value.completedAt) ? { completedAt: value.completedAt } : {})
  }
}

function parseProvenance(value: unknown): AgentChildWorkProvenance | null {
  if (
    !isPlainRecord(value) ||
    !hasOnlyKeys(value, ['source', 'producerId']) ||
    (value.source !== 'hook' &&
      value.source !== 'structured-session' &&
      value.source !== 'restore' &&
      value.source !== 'transport') ||
    !isBoundedString(value.producerId)
  ) {
    return null
  }
  return { source: value.source, producerId: value.producerId }
}

function parseInvocationHistory(value: unknown): AgentChildWorkInvocationHistory[] | null {
  if (!Array.isArray(value) || value.length > AGENT_CHILD_WORK_INVOCATION_HISTORY_MAX) {
    return null
  }
  const history: AgentChildWorkInvocationHistory[] = []
  for (const candidate of value) {
    if (
      !isPlainRecord(candidate) ||
      !hasOnlyKeys(candidate, ['fence'], ['outcome', 'settledAt']) ||
      (candidate.outcome !== undefined && !isOutcome(candidate.outcome)) ||
      (candidate.settledAt !== undefined && !isTimestamp(candidate.settledAt))
    ) {
      return null
    }
    const fence = parseAgentChildWorkInvocationFence(candidate.fence)
    if (!fence) {
      return null
    }
    history.push({
      fence,
      ...(isOutcome(candidate.outcome) ? { outcome: candidate.outcome } : {}),
      ...(isTimestamp(candidate.settledAt) ? { settledAt: candidate.settledAt } : {})
    })
  }
  return history
}

function parseOptionalLabel(
  value: unknown,
  maxLength = AGENT_CHILD_WORK_LABEL_MAX_LENGTH
): string | null {
  return value === undefined ? '' : isChildWorkText(value, maxLength) ? value : null
}

const REQUIRED_KEYS = [
  'childWorkId',
  'parent',
  'provider',
  'kind',
  'state',
  'membership',
  'firstObservedAt',
  'observedAt',
  'stoppable',
  'invocation',
  'provenance'
] as const
const OPTIONAL_KEYS = [
  'outcome',
  'outcomeBasis',
  'name',
  'description',
  'agentType',
  'model',
  'effort',
  'totalTokens',
  'providerTiming',
  'parentChildWorkId',
  'residency',
  'startUnsaved',
  'operation',
  'lastMessage',
  'workflow',
  'settledAt',
  'previousInvocations'
] as const

type OwnFacts = Record<string, unknown> &
  Pick<
    AgentChildWorkInput,
    | 'childWorkId'
    | 'provider'
    | 'kind'
    | 'state'
    | 'membership'
    | 'outcome'
    | 'settledAt'
    | 'firstObservedAt'
    | 'observedAt'
    | 'stoppable'
    | 'totalTokens'
  >

/** Checks the keys and every plain value; nested records have parsers of their own. */
function hasValidOwnFacts(value: Record<string, unknown>): value is OwnFacts {
  return (
    hasOnlyKeys(value, REQUIRED_KEYS, OPTIONAL_KEYS) &&
    isBoundedString(value.childWorkId) &&
    isBoundedString(value.provider) &&
    isKind(value.kind) &&
    isState(value.state) &&
    isMembership(value.membership) &&
    (value.outcome === undefined || isOutcome(value.outcome)) &&
    (value.outcomeBasis === undefined ||
      (value.outcomeBasis === 'stop-acknowledged' && value.membership === 'settled')) &&
    (value.startUnsaved === undefined || value.startUnsaved === true) &&
    (value.settledAt === undefined || isTimestamp(value.settledAt)) &&
    isTimestamp(value.firstObservedAt) &&
    isTimestamp(value.observedAt) &&
    value.firstObservedAt <= value.observedAt &&
    typeof value.stoppable === 'boolean' &&
    (value.totalTokens === undefined || isChildWorkTokenCount(value.totalTokens))
  )
}

/** An invocation has one place: the current one, or one entry in the history. */
function repeatsInvocation(
  history: readonly AgentChildWorkInvocationHistory[],
  invocation: AgentChildWorkInvocationFence
): boolean {
  const fenceKeys = history.map((entry) => `${entry.fence.invocationId}\0${entry.fence.generation}`)
  return (
    new Set(fenceKeys).size !== fenceKeys.length ||
    history.some((entry) => agentChildWorkFencesEqual(entry.fence, invocation))
  )
}

/** Strict host-store integrity gate, never a cross-version decoder: unknown keys/arms or malformed facts reject the record as a writer bug. Admission drops bad provider facts first. Foreign records/views need permissive decoding or negotiation. */
export function parseAgentChildWorkInput(value: unknown): AgentChildWorkInput | null {
  if (!isPlainRecord(value) || !hasValidOwnFacts(value)) {
    return null
  }
  const parent = parseAgentStatusSubject(value.parent)
  const invocation = parseAgentChildWorkInvocationFence(value.invocation)
  const provenance = parseProvenance(value.provenance)
  const timing =
    value.providerTiming === undefined
      ? undefined
      : parseAgentChildWorkProviderTiming(value.providerTiming)
  const history =
    value.previousInvocations === undefined
      ? undefined
      : parseInvocationHistory(value.previousInvocations)
  const labels = {
    name: parseOptionalLabel(value.name),
    description: parseOptionalLabel(value.description, AGENT_CHILD_WORK_DESCRIPTION_MAX_LENGTH),
    agentType: parseOptionalLabel(value.agentType),
    model: parseOptionalLabel(value.model),
    effort: parseOptionalLabel(value.effort)
  }
  const activity = parseAgentChildWorkActivityFields(value, {
    childWorkId: value.childWorkId,
    firstObservedAt: value.firstObservedAt,
    observedAt: value.observedAt
  })
  const workflow =
    value.workflow === undefined ? undefined : parseAgentChildWorkWorkflow(value.workflow)
  if (
    workflow === null ||
    !parent ||
    !invocation ||
    !provenance ||
    timing === null ||
    history === null ||
    !activity ||
    Object.values(labels).includes(null)
  ) {
    return null
  }
  // Legacy settled records missing outcome/time remain unknown at their last evidence, never success.
  const settled = value.membership === 'settled'
  const outcome = value.outcome ?? (settled ? 'unknown' : undefined)
  const settledAt = value.settledAt ?? (settled ? value.observedAt : undefined)
  if (
    !isAgentChildWorkLifecycleLegal({
      kind: value.kind,
      state: value.state,
      membership: value.membership,
      outcome,
      settledAt,
      operation: activity.operation,
      firstObservedAt: value.firstObservedAt,
      observedAt: value.observedAt
    })
  ) {
    return null
  }
  if (history && repeatsInvocation(history, invocation)) {
    return null
  }
  return {
    childWorkId: value.childWorkId,
    parent,
    provider: value.provider,
    kind: value.kind,
    state: value.state,
    membership: value.membership,
    ...(outcome !== undefined ? { outcome } : {}),
    ...(value.outcomeBasis === 'stop-acknowledged' ? { outcomeBasis: value.outcomeBasis } : {}),
    ...(labels.name ? { name: labels.name } : {}),
    ...(labels.description ? { description: labels.description } : {}),
    ...(labels.agentType ? { agentType: labels.agentType } : {}),
    ...(labels.model ? { model: labels.model } : {}),
    ...(labels.effort ? { effort: labels.effort } : {}),
    ...(value.totalTokens !== undefined ? { totalTokens: value.totalTokens } : {}),
    ...(timing ? { providerTiming: timing } : {}),
    ...activity,
    ...(workflow ? { workflow } : {}),
    ...(value.startUnsaved === true ? { startUnsaved: true } : {}),
    firstObservedAt: value.firstObservedAt,
    observedAt: value.observedAt,
    ...(settledAt !== undefined ? { settledAt } : {}),
    stoppable: value.stoppable,
    invocation,
    ...(history ? { previousInvocations: history } : {}),
    provenance
  }
}

export function parseAgentChildWorkRecord(value: unknown): AgentChildWorkRecord | null {
  if (!isPlainRecord(value) || !isNonNegativeSafeInteger(value.revision)) {
    return null
  }
  const input = { ...value }
  delete input.revision
  const parsed = parseAgentChildWorkInput(input)
  return parsed ? { ...parsed, revision: value.revision } : null
}
