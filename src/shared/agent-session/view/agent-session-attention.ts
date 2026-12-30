// Share attention identity/wording across desktop banners/unread and execution-host mobile pushes.

import {
  agentSessionScopeKey,
  agentSessionExecutionLocationsEqual,
  isAgentSessionExecutionLocation,
  type AgentSessionExecutionLocation
} from '../lifecycle/agent-session-record'
import type { AgentJournalCursor } from '../journal/agent-session-journal-identity'
import type { AgentSessionTurnCompletionEvent } from './agent-session-turn-completion-wire'
import {
  AGENT_JOURNAL_TURN_OUTCOMES,
  type AgentJournalTurnOutcome
} from '../../agent-status/lifecycle/agent-turn-outcome'

/** What the host says needs the user: a settled request, or a prompt it raised. */
export type AgentSessionAttentionEdge = Extract<
  AgentSessionTurnCompletionEvent,
  { type: 'completion' | 'prompt' }
>

export type StructuredAttentionOrigin = {
  scope: AgentSessionExecutionLocation
  sessionId: string
  cause: { kind: 'prompt'; promptId: string } | { kind: 'completion'; requestId: string }
  journalCursor: AgentJournalCursor
}

export type StructuredAttentionRead = {
  sessionId: string
  observedCursor: AgentJournalCursor
  scope?: AgentSessionExecutionLocation
}
export function isStructuredAttentionRead(value: unknown): value is StructuredAttentionRead {
  if (
    !value ||
    typeof value !== 'object' ||
    !('sessionId' in value) ||
    !('observedCursor' in value)
  ) {
    return false
  }
  return (
    typeof value.sessionId === 'string' &&
    value.sessionId.length > 0 &&
    isAttentionCursor(value.observedCursor) &&
    (!('scope' in value) || isAgentSessionExecutionLocation(value.scope))
  )
}

export function isAttentionCursor(value: unknown): value is AgentJournalCursor {
  return (
    !!value &&
    typeof value === 'object' &&
    'epoch' in value &&
    typeof value.epoch === 'string' &&
    value.epoch.length > 0 &&
    'sequence' in value &&
    typeof value.sequence === 'number' &&
    Number.isSafeInteger(value.sequence) &&
    value.sequence >= 0
  )
}
export type StructuredAttentionState = {
  scope: AgentSessionExecutionLocation
  sessionId: string
  pendingPromptIds: readonly string[]
  executionHost?: `runtime:${string}`
  /** Where in the journal this state was read; a prompt raised later is not settled by it. */
  journalCursor?: AgentJournalCursor
}

/** The state shows its session no longer waits on this prompt. */
export function structuredPromptNoLongerPending(
  origin: StructuredAttentionOrigin | undefined,
  executionHost: StructuredAttentionState['executionHost'],
  state: StructuredAttentionState
): boolean {
  return (
    origin?.cause.kind === 'prompt' &&
    origin.sessionId === state.sessionId &&
    executionHost === state.executionHost &&
    agentSessionExecutionLocationsEqual(origin.scope, state.scope) &&
    !state.pendingPromptIds.includes(origin.cause.promptId)
  )
}

/** Like structuredPromptNoLongerPending, but a state read before the prompt was raised knows nothing of it. */
export function structuredPromptWasSettled(
  origin: StructuredAttentionOrigin | undefined,
  executionHost: StructuredAttentionState['executionHost'],
  state: StructuredAttentionState
): boolean {
  return (
    origin !== undefined &&
    structuredPromptNoLongerPending(origin, executionHost, state) &&
    (state.journalCursor?.epoch !== origin.journalCursor.epoch ||
      state.journalCursor.sequence >= origin.journalCursor.sequence)
  )
}

export function structuredAttentionOrigin(
  edge: AgentSessionAttentionEdge
): StructuredAttentionOrigin | undefined {
  const payload = edge.type === 'prompt' ? edge.prompt : edge.completion
  if (!payload.journalCursor) {
    return undefined
  }
  return {
    scope: payload.scope,
    sessionId: payload.sessionId,
    journalCursor: payload.journalCursor,
    cause:
      edge.type === 'prompt'
        ? { kind: 'prompt', promptId: edge.prompt.promptId }
        : { kind: 'completion', requestId: edge.completion.turnId }
  }
}

export function attentionOriginWasRead(
  origin: StructuredAttentionOrigin | undefined,
  read: StructuredAttentionRead
): boolean {
  return (
    origin !== undefined &&
    origin.sessionId === read.sessionId &&
    (!read.scope || agentSessionExecutionLocationsEqual(origin.scope, read.scope)) &&
    origin.journalCursor.epoch === read.observedCursor.epoch &&
    origin.journalCursor.sequence <= read.observedCursor.sequence
  )
}

export function isStructuredAttentionOrigin(value: unknown): value is StructuredAttentionOrigin {
  if (
    !value ||
    typeof value !== 'object' ||
    !('scope' in value) ||
    !('sessionId' in value) ||
    !('cause' in value) ||
    !('journalCursor' in value)
  ) {
    return false
  }
  const { cause, journalCursor } = value
  return (
    isAgentSessionExecutionLocation(value.scope) &&
    typeof value.sessionId === 'string' &&
    value.sessionId.length > 0 &&
    !!cause &&
    typeof cause === 'object' &&
    'kind' in cause &&
    ((cause.kind === 'prompt' && 'promptId' in cause && typeof cause.promptId === 'string') ||
      (cause.kind === 'completion' &&
        'requestId' in cause &&
        typeof cause.requestId === 'string')) &&
    isAttentionCursor(journalCursor)
  )
}

/** Session acknowledgement retires all host-minted attention keys with this prefix. */
export function agentSessionAttentionSubjectPrefix(
  scope: AgentSessionExecutionLocation,
  sessionId: string
): string {
  const parts = ['agent-attention', agentSessionScopeKey(scope), sessionId]
  return `${parts.map(encodeURIComponent).join(':')}:`
}

/** Desktop/mobile delivery and retirement share one edge key; dedupe by identity rather than time windows. */
export function agentSessionAttentionKey(edge: AgentSessionAttentionEdge): string {
  if (edge.type === 'prompt') {
    return agentSessionPromptAttentionKey(
      edge.prompt.scope,
      edge.prompt.sessionId,
      edge.prompt.promptId
    )
  }
  const { scope, sessionId, turnId } = edge.completion
  return `${agentSessionAttentionSubjectPrefix(scope, sessionId)}turn:${encodeURIComponent(turnId)}`
}

export function agentSessionPromptAttentionKey(
  scope: AgentSessionExecutionLocation,
  sessionId: string,
  promptId: string
): string {
  return `${agentSessionAttentionSubjectPrefix(scope, sessionId)}prompt:${encodeURIComponent(promptId)}`
}

export function agentSessionQuestionAttentionKey(
  scope: AgentSessionExecutionLocation,
  sessionId: string,
  questionId: string
): string {
  return `${agentSessionAttentionSubjectPrefix(scope, sessionId)}question:${encodeURIComponent(questionId)}`
}

export function isAgentSessionQuestionAttentionKey(key: string | undefined): boolean {
  const parts = key?.startsWith('agent-attention:') ? key.split(':') : undefined
  return parts?.length === 5 && parts[0] === 'agent-attention' && parts[3] === 'question'
}

/** Share edge wording across surfaces; blocked means needs input, and null carries no news. */
export function agentSessionAttentionNews(
  edge: AgentSessionAttentionEdge
): { agentState: 'blocked' | 'done'; outcome?: AgentJournalTurnOutcome } | null {
  if (edge.type === 'prompt') {
    return { agentState: 'blocked' }
  }
  const { outcome, awaitingUser, quiet } = edge.completion
  // ABSENT OUTCOME IS UNKNOWN: a host that predates the field must not read as any verdict.
  if (!AGENT_JOURNAL_TURN_OUTCOMES.includes(outcome)) {
    return null
  }
  // A bot that ended on its quiet marker, or a failure its host already told of, is no news.
  if (quiet === true && awaitingUser !== true) {
    return null
  }
  // A failure is news of its own even while a prompt waits; only a clean settle reads as the prompt.
  return {
    agentState: awaitingUser === true && outcome === 'success' ? 'blocked' : 'done',
    outcome
  }
}

/** The session-wide preview is an earlier turn's reply when the settled turn wrote none. */
export function agentSessionAttentionAssistantMessage(
  edge: AgentSessionAttentionEdge,
  lastAssistantMessage: string | undefined
): string | undefined {
  const completion = edge.type === 'completion' ? edge.completion : undefined
  if (completion?.withoutAssistantMessage) {
    return undefined
  }
  return typeof completion?.lastAssistantMessage === 'string'
    ? completion.lastAssistantMessage
    : lastAssistantMessage
}
