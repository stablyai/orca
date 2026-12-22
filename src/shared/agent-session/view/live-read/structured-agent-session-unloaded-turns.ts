import { rowsBesideStreamedText } from '../structured-agent-session-streamed-text-rows'
import { latestTurnAfterStructuredAgentSessionBatch } from '../structured-agent-session-live-turn'
import type { AgentSessionLatestTurn, AgentSessionSubscribeEvent } from '../../agent-session-wire'
import { isAgentSessionContextClear } from '../../conversation-context/agent-session-context-clear'
import { isRootAgentJournalItem } from '../../journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../lifecycle/records/agent-session-turn-record'
import type { StructuredAgentSessionState } from './structured-agent-session-reducer'

export function turnsAfterBatch(
  state: StructuredAgentSessionState,
  items: readonly AgentJournalRenderItem[],
  event: Extract<AgentSessionSubscribeEvent, { type: 'batch' }>,
  outside: readonly AgentJournalRenderItem[]
) {
  const latestTurn = latestTurnAfterStructuredAgentSessionBatch(state.latestTurn, event)
  if (latestTurn === state.latestTurn && !outside.length) {
    if (
      !state.unloadedTurns ||
      rowsBesideStreamedText(items) === rowsBesideStreamedText(state.items)
    ) {
      return {}
    }
    const additions = event.batch.items
    if (
      !event.batch.removedItemIds.length &&
      items.length === state.items.length + additions.length &&
      !additions.some((item) => isAgentSessionContextClear(item.body))
    ) {
      return {}
    }
  }
  const lostTurnRow = outside.some((item) => readAgentJournalTurn(item.body) !== null)
  return {
    latestTurn,
    unloadedTurns: retainUnloadedTurns(
      state,
      items,
      latestTurn,
      outside,
      event.batch.removedItemIds
    ),
    ...(lostTurnRow ? { unloadedTurnRevisions: (state.unloadedTurnRevisions ?? 0) + 1 } : {})
  }
}

/** A new turn replaces latestTurn. Keep a displaced record only while its tail is on screen. */
export function retainUnloadedTurns(
  state: StructuredAgentSessionState,
  items: readonly AgentJournalRenderItem[],
  latest: AgentSessionLatestTurn | null | undefined,
  outside: readonly AgentJournalRenderItem[] = [],
  removed: readonly string[] = []
): readonly AgentSessionLatestTurn[] | undefined {
  if (!latest) {
    return undefined
  }
  const old = state.latestTurn
  const displaced = old && old.itemId !== latest.itemId && old.turn.state !== 'running'
  if (!displaced && !state.unloadedTurns && !outside.length) {
    return undefined
  }
  const records = new Map(state.unloadedTurns?.map((turn) => [turn.itemId, turn]))
  if (displaced) {
    records.set(old.itemId, old)
  }
  for (const item of outside) {
    const turn = readAgentJournalTurn(item.body)
    if (turn && isRootAgentJournalItem(item) && turn.state !== 'running') {
      records.set(item.itemId, { itemId: item.itemId, observedAt: item.observedAt, turn })
    } else {
      records.delete(item.itemId)
    }
  }
  records.delete(latest.itemId)
  for (const id of removed) {
    records.delete(id)
  }
  if (!records.size) {
    return undefined
  }
  const referenced = new Set<string>()
  for (const item of items) {
    if (records.delete(item.itemId) && !records.size) {
      return undefined
    }
    if (isAgentSessionContextClear(item.body)) {
      referenced.clear()
    } else if (item.turnScope?.kind === 'turn' && records.has(item.turnScope.turnItemId)) {
      referenced.add(item.turnScope.turnItemId)
    }
  }
  const kept = [...records.values()].filter(({ itemId }) => referenced.has(itemId))
  if (
    state.unloadedTurns?.length === kept.length &&
    kept.every((turn, index) => turn === state.unloadedTurns?.[index])
  ) {
    return state.unloadedTurns
  }
  return kept.length ? kept : undefined
}
