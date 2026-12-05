// Keep every retry in the journal: hide root retries covered by live activity, and collapse the rest per agent run.

import type { AgentSessionLatestTurn } from '../../../agent-session/agent-session-wire'
import { agentJournalItemSubagentId } from '../../../agent-session/journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../../agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../agent-session/lifecycle/records/agent-session-turn-record'
import type { NativeChatMessage } from '../../native-chat-types'
import { isNativeChatContextClear } from '../../../agent-session/conversation-context/agent-session-context-clear'

export type NativeChatProviderRetryVisibility = {
  /** Turn IDs whose live activity carried structured `retry` info from the host. */
  retryActivityTurnIds?: readonly string[]
  latestTurn?: AgentSessionLatestTurn | null
}

export function isNativeChatProviderRetryRow(message: NativeChatMessage): boolean {
  const block = message.blocks.length === 1 ? message.blocks[0] : undefined
  return (
    message.role === 'system' &&
    block?.type === 'text' &&
    block.failure?.kind === 'providerRetrying'
  )
}

/** Root `providerRetrying` item IDs covered by the live turn activity line; older hosts and subagent retries keep their rows. */
export function liveActivityCoveredProviderRetryItemIds(
  items: readonly AgentJournalRenderItem[],
  visibility?: NativeChatProviderRetryVisibility
): ReadonlySet<string> | undefined {
  const turnIds = visibility?.retryActivityTurnIds
  if (!turnIds?.length) {
    return undefined
  }
  const retryTurns = new Set(turnIds)
  const turnRows: { sequence: number; turnId: string }[] = []
  const coveredTurnItemIds = new Set<string>()
  for (const item of items) {
    const turn = readAgentJournalTurn(item.body)
    if (!turn) {
      continue
    }
    turnRows.push({ sequence: item.sequence, turnId: turn.turnId })
    if (retryTurns.has(turn.turnId)) {
      coveredTurnItemIds.add(item.itemId)
    }
  }
  const latestTurn = visibility?.latestTurn
  if (latestTurn && retryTurns.has(latestTurn.turn.turnId)) {
    coveredTurnItemIds.add(latestTurn.itemId)
  }
  const covered = new Set<string>()
  for (const item of items) {
    if (
      item.body.kind !== 'status' ||
      item.body.failure?.kind !== 'providerRetrying' ||
      agentJournalItemSubagentId(item) !== null
    ) {
      continue
    }
    if (item.turnScope?.kind === 'turn') {
      if (coveredTurnItemIds.has(item.turnScope.turnItemId)) {
        covered.add(item.itemId)
      }
      continue
    }
    // Thread-scoped retry rows emitted before the turn record opened belong to the next turn, or the latest active turn.
    const nextTurn = turnRows.find((turn) => turn.sequence >= item.sequence)
    const owningTurnId =
      nextTurn?.turnId ??
      turnRows.findLast((turn) => turn.sequence <= item.sequence)?.turnId ??
      latestTurn?.turn.turnId
    if (owningTurnId && retryTurns.has(owningTurnId)) {
      covered.add(item.itemId)
    }
  }
  return covered.size > 0 ? covered : undefined
}

/** Track runs per agent: hide root retries covered by live activity and collapse remaining runs to their latest row. */
export function collapseProviderRetryRuns(
  messages: readonly NativeChatMessage[],
  omittedRetryItemIds?: ReadonlySet<string>
): readonly NativeChatMessage[] {
  if (!messages.some(isNativeChatProviderRetryRow)) {
    return messages
  }
  // Each agent's open run, as the index of its latest row in `drawn`.
  const openRuns = new Map<string | null, number>()
  const drawn: (NativeChatMessage | null)[] = []
  for (const message of messages) {
    if (isNativeChatContextClear(message)) {
      openRuns.clear()
    }
    if (!isNativeChatProviderRetryRow(message)) {
      if (openRuns.size > 0) {
        openRuns.delete(agentJournalItemSubagentId(message))
      }
      drawn.push(message)
      continue
    }
    if (omittedRetryItemIds?.has(message.id)) {
      continue
    }
    const agent = agentJournalItemSubagentId(message)
    const previous = openRuns.get(agent)
    if (previous !== undefined) {
      drawn[previous] = null
    }
    openRuns.set(agent, drawn.length)
    drawn.push(message)
  }
  return drawn.filter((message) => message !== null)
}
