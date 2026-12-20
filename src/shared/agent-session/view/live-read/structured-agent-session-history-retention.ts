import type { StructuredAgentSessionState } from './structured-agent-session-reducer'
import {
  hasExcessRetainedItems,
  MAX_RETAINED_ITEMS,
  MAX_RETAINED_OWN_ITEMS,
  mergeSubmissions,
  trimRetainedItems
} from '../structured-agent-session-item-retention'
import { retainUnloadedTurns } from './structured-agent-session-unloaded-turns'
import { readAgentJournalTurn } from '../../lifecycle/records/agent-session-turn-record'
import { agentSessionHasOlderTranscript } from '../../conversation-context/agent-session-context-clear'

export function hasExcessStructuredAgentSessionHistory(
  state: StructuredAgentSessionState,
  ownLimit = MAX_RETAINED_OWN_ITEMS
): boolean {
  return hasExcessRetainedItems(
    state.items,
    Math.min(ownLimit, MAX_RETAINED_OWN_ITEMS),
    Math.min(4 * ownLimit, MAX_RETAINED_ITEMS)
  )
}

export function trimStructuredAgentSessionHistory(
  state: StructuredAgentSessionState,
  /** Fewer own rows to keep than the retention cap, for a transcript no reader shows. */
  ownLimit = MAX_RETAINED_OWN_ITEMS
): StructuredAgentSessionState {
  const items = trimRetainedItems(
    state.items,
    Math.min(ownLimit, MAX_RETAINED_OWN_ITEMS),
    Math.min(4 * ownLimit, MAX_RETAINED_ITEMS)
  )
  if (
    items === state.items &&
    state.retainedOwnItemLimit === MAX_RETAINED_OWN_ITEMS &&
    state.retainedItemCap === MAX_RETAINED_ITEMS
  ) {
    return state
  }
  const outside = state.items.slice(0, state.items.length - items.length)
  const lostTurnRow = outside.some((item) => readAgentJournalTurn(item.body) !== null)
  return {
    ...state,
    items,
    unloadedTurns: retainUnloadedTurns(state, items, state.latestTurn, outside),
    retainedOwnItemLimit: MAX_RETAINED_OWN_ITEMS,
    retainedItemCap: MAX_RETAINED_ITEMS,
    submissions: mergeSubmissions(state.submissions, [], items),
    hasOlder: agentSessionHasOlderTranscript(items, state.hasOlder || items !== state.items),
    ...(lostTurnRow ? { unloadedTurnRevisions: (state.unloadedTurnRevisions ?? 0) + 1 } : {})
  }
}
