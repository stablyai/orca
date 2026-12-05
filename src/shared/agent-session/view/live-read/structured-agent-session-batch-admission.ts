import type { AgentJournalCursor } from '../../journal/agent-session-journal-identity'
import type { AgentJournalRenderItem } from '../../journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../lifecycle/records/agent-session-turn-record'
import type { AgentSessionSubscribeEvent, AgentSessionTurnActivity } from '../../agent-session-wire'
import type { AgentSessionBackgroundTaskState } from '../../background-tasks/agent-session-background-task-wire'
import { backgroundTaskStatesEqual } from '../../background-tasks/agent-session-background-task-state-equality'
import { admitAgentSessionBackgroundTaskState } from '../../background-tasks/agent-session-background-task-state-admission'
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

const MAX_RETAINED_RETRY_TURN_IDS = 64

/** Record turn IDs whose live activity carried structured retry info so their root retry rows stay hidden after recovery. */
export function recordRetryActivityTurnIds(
  current: readonly string[] | undefined,
  activity: AgentSessionTurnActivity | null | undefined
): readonly string[] | undefined {
  if (!activity?.retry) {
    return current
  }
  if (current?.includes(activity.turnId)) {
    return current
  }
  const next = current ? [...current, activity.turnId] : [activity.turnId]
  return next.length > MAX_RETAINED_RETRY_TURN_IDS
    ? next.slice(next.length - MAX_RETAINED_RETRY_TURN_IDS)
    : next
}

export function backgroundTasksAfterBatch(
  event: Extract<AgentSessionSubscribeEvent, { type: 'batch' }>,
  current: AgentSessionBackgroundTaskState | null | undefined,
  opensSubscription: boolean
): AgentSessionBackgroundTaskState | null | undefined {
  if (event.backgroundTasks !== undefined) {
    return admitAgentSessionBackgroundTaskState(event.backgroundTasks, current)
  }
  return opensSubscription ? undefined : current
}

function retryActivityTurnIdsField(ids: readonly string[] | undefined): {
  retryActivityTurnIds?: readonly string[]
} {
  return ids ? { retryActivityTurnIds: ids } : {}
}

export function retryActivityTurnIdsAfterBatch(
  current: readonly string[] | undefined,
  activity: AgentSessionTurnActivity | null | undefined
): { retryActivityTurnIds?: readonly string[] } {
  return retryActivityTurnIdsField(recordRetryActivityTurnIds(current, activity))
}

export function retryActivityTurnIdsAfterHistoryPage(
  state: StructuredAgentSessionState,
  pageEpoch: string
): { retryActivityTurnIds?: readonly string[] } {
  return state.epoch !== null && pageEpoch === state.epoch
    ? retryActivityTurnIdsField(state.retryActivityTurnIds)
    : {}
}

export function retryActivityTurnIdsAfterSnapshot(
  state: StructuredAgentSessionState,
  event: Extract<AgentSessionSubscribeEvent, { type: 'snapshot' | 'reset' }>
): { retryActivityTurnIds?: readonly string[] } {
  const carried =
    event.type === 'snapshot' && state.epoch !== null && event.page.epoch === state.epoch
      ? state.retryActivityTurnIds
      : undefined
  return retryActivityTurnIdsField(recordRetryActivityTurnIds(carried, event.activity))
}

export function batchDroppedTurnRowOutsideWindow(
  batchItems: readonly AgentJournalRenderItem[],
  liveItems: readonly AgentJournalRenderItem[],
  merged: readonly AgentJournalRenderItem[],
  retained: readonly AgentJournalRenderItem[]
): boolean {
  const droppedFromBatch =
    liveItems.length < batchItems.length
      ? batchItems.filter((item) => !liveItems.includes(item))
      : []
  const trimmedFromHead = merged.slice(0, merged.length - retained.length)
  return (
    droppedFromBatch.some((item) => readAgentJournalTurn(item.body) !== null) ||
    trimmedFromHead.some((item) => readAgentJournalTurn(item.body) !== null)
  )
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
