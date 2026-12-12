import type { AgentJournalCursor } from '../../journal/agent-session-journal-identity'
import type {
  AgentSessionPromptSuggestion,
  AgentSessionSubscribeEvent,
  AgentSessionTurnActivity
} from '../../agent-session-wire'
import type { AgentSessionBackgroundTaskState } from '../../background-tasks/agent-session-background-task-wire'
import { backgroundTaskStatesEqual } from '../../background-tasks/agent-session-background-task-state-equality'
import { isAgentSessionContextClear } from '../../conversation-context/agent-session-context-clear'
import {
  sameAgentSessionContextUsage,
  type AgentSessionContextUsage
} from '../../conversation-context/agent-session-context-usage'
import type { AgentSessionCurrentRequestsState } from '../../requests/agent-session-current-requests'
import { restatesStructuredAgentSessionHostWork } from '../structured-agent-session-live-turn'
import {
  NO_STRUCTURED_AGENT_SUBAGENT_ROSTER,
  type StructuredAgentSubagentRoster
} from '../structured-agent-session-subagent-roster'
import type { StructuredAgentSessionState } from './structured-agent-session-reducer'

/** The one batch rule: same epoch, and never behind the applied cursor. The reducer and the
 *  exact-command latch share it, so the latch never grants from a frame the reducer drops. */
export function admitsAgentSessionBatch(
  state: { epoch: string | null; cursor: AgentJournalCursor | null },
  cursor: AgentJournalCursor
): boolean {
  return state.epoch === cursor.epoch && !(state.cursor && cursor.sequence < state.cursor.sequence)
}

export function liveContextUsageAfterBatch(
  event: Extract<AgentSessionSubscribeEvent, { type: 'batch' }>,
  current: AgentSessionContextUsage | null | undefined,
  opensSubscription = false
): AgentSessionContextUsage | null | undefined {
  if (event.contextUsage !== undefined) {
    return event.contextUsage
  }
  if (opensSubscription) {
    return null
  }
  return event.batch.items.some((item) => isAgentSessionContextClear(item.body)) ? null : current
}

/** An opening frame replaces what a detached reader kept, so a suggestion from an older turn
 *  never shows; the host restates its current one right after the opening frames. */
export function promptSuggestionAfterBatch(
  event: Extract<AgentSessionSubscribeEvent, { type: 'batch' }>,
  current: AgentSessionPromptSuggestion | null | undefined,
  opensSubscription = false
): AgentSessionPromptSuggestion | null | undefined {
  if (event.promptSuggestion !== undefined) {
    return event.promptSuggestion
  }
  return opensSubscription ? null : current
}

/** Preserve an active mid-turn overlay across same-epoch catch-up snapshots unless context cleared. */
export function liveContextUsageAfterSnapshot(
  state: StructuredAgentSessionState,
  event: Extract<AgentSessionSubscribeEvent, { type: 'snapshot' | 'reset' }>,
  opensSubscription = false
): AgentSessionContextUsage | null | undefined {
  if (
    event.type !== 'snapshot' ||
    opensSubscription ||
    state.epoch === null ||
    event.page.epoch !== state.epoch ||
    !state.liveContextUsage
  ) {
    return undefined
  }
  const appliedSeq = state.cursor?.sequence ?? 0
  const cleared = event.page.items.some(
    (item) => item.sequence > appliedSeq && isAgentSessionContextClear(item.body)
  )
  return cleared ? null : state.liveContextUsage
}

function sameAgentSessionTurnActivity(
  left: AgentSessionTurnActivity | null | undefined,
  right: AgentSessionTurnActivity | null | undefined
): boolean {
  if (left?.turnId !== right?.turnId || left?.text !== right?.text) {
    return false
  }
  const leftRetry = left?.retry
  const rightRetry = right?.retry
  if (leftRetry === rightRetry) {
    return true
  }
  return (
    leftRetry?.kind === rightRetry?.kind &&
    leftRetry?.attempt === rightRetry?.attempt &&
    leftRetry?.maxAttempts === rightRetry?.maxAttempts &&
    leftRetry?.retryAt === rightRetry?.retryAt &&
    leftRetry?.rawMessage === rightRetry?.rawMessage
  )
}

export function isNoopAgentSessionBatch(input: {
  state: StructuredAgentSessionState
  event: Extract<AgentSessionSubscribeEvent, { type: 'batch' }>
  journalUnchanged: boolean
  subagentRoster: StructuredAgentSubagentRoster
  backgroundTasks: AgentSessionBackgroundTaskState | null | undefined
  activity: StructuredAgentSessionState['activity']
  promptSuggestion: StructuredAgentSessionState['promptSuggestion']
  liveContextUsage: StructuredAgentSessionState['liveContextUsage']
  requests: AgentSessionCurrentRequestsState
}): boolean {
  const { state, event } = input
  return (
    event.batch.cursor.sequence === state.cursor?.sequence &&
    input.journalUnchanged &&
    input.subagentRoster === (state.subagentRoster ?? NO_STRUCTURED_AGENT_SUBAGENT_ROSTER) &&
    (event.fence === undefined || event.fence === state.fence) &&
    (event.commands === undefined || event.commands === state.commands) &&
    (event.queuedMessages === undefined || event.queuedMessages === state.queuedMessages) &&
    (event.queuePause === undefined || event.queuePause === state.queuePause) &&
    (event.nextQueuedMessageId === undefined ||
      event.nextQueuedMessageId === state.nextQueuedMessageId) &&
    backgroundTaskStatesEqual(input.backgroundTasks, state.backgroundTasks) &&
    restatesStructuredAgentSessionHostWork(event, state) &&
    sameAgentSessionTurnActivity(input.activity, state.activity) &&
    input.promptSuggestion?.id === state.promptSuggestion?.id &&
    sameAgentSessionContextUsage(input.liveContextUsage, state.liveContextUsage) &&
    state.status === 'ready' &&
    state.error === undefined &&
    input.requests.currentRequests === state.currentRequests &&
    input.requests.requestMarker === state.requestMarker &&
    input.requests.requestAuthority === state.requestAuthority
  )
}
