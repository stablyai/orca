import { AGENT_STATE_HISTORY_MAX, type AgentStateHistoryEntry } from './agent-state-history'
import type { AgentStatusEntry, ParsedAgentStatusPayload } from '../contracts/agent-status-types'
import { agentVerdictFields } from './agent-main-agent-verdict'

/** Move the previous state into history on switches and retain its first-observed clock; never record session boundaries. */
export function resolveAgentStatusLiveEntryStateHistory(
  existing: AgentStatusEntry | undefined,
  payload: Pick<ParsedAgentStatusPayload, 'state' | 'sessionBoundary'>,
  updatedAt: number
): {
  history: AgentStateHistoryEntry[]
  lastCompletedAssistantMessage: string | undefined
  lastCompletedAssistantMessageIsReply: boolean
  stateObservedAt: number | undefined
} {
  let history: AgentStateHistoryEntry[] = existing?.stateHistory ?? []
  let lastCompletedAssistantMessage = existing?.lastCompletedAssistantMessage
  let lastCompletedAssistantMessageIsReply = existing?.lastCompletedAssistantMessageIsReply === true
  const boundaryLandsOnRealDone =
    existing?.state === 'done' &&
    existing.sessionBoundary !== true &&
    payload.state === 'done' &&
    payload.sessionBoundary === true
  const switchesState = existing?.state !== payload.state || boundaryLandsOnRealDone
  if (
    existing &&
    switchesState &&
    !(existing.state === 'done' && existing.sessionBoundary === true)
  ) {
    history = [
      ...history,
      {
        state: existing.state,
        prompt: existing.prompt,
        startedAt: existing.stateStartedAt,
        observedAt: existing.stateObservedAt,
        ...agentVerdictFields(existing)
      }
    ]
    if (history.length > AGENT_STATE_HISTORY_MAX) {
      history = history.slice(history.length - AGENT_STATE_HISTORY_MAX)
    }
    if (existing.state === 'done') {
      lastCompletedAssistantMessage = existing.lastAssistantMessage
      lastCompletedAssistantMessageIsReply = !existing.lastAssistantMessageIsToolOutput
    }
  }
  return {
    history,
    lastCompletedAssistantMessage,
    lastCompletedAssistantMessageIsReply,
    stateObservedAt: switchesState ? updatedAt : existing?.stateObservedAt
  }
}
