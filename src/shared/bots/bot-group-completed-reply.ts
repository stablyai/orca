import type { AgentJournalRenderItem } from '../agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurnOutcome } from '../agent-session/lifecycle/records/agent-session-turn-record'
import { structuredAgentSessionTurnReply } from '../agent-session/requests/structured-agent-session-turn-reply'
import { quietBotResultText } from '../bot-quiet-result'

export function botGroupCompletedText(items: readonly AgentJournalRenderItem[]): string | null {
  return botGroupCompletedReply(items)?.text ?? null
}

/** A turn's finished reply (`text` cut for room history, `full` whole) and when it finished; null
 *  until it completes with text. */
export function botGroupCompletedReply(
  items: readonly AgentJournalRenderItem[]
): { text: string; full: string; completedAt: number | undefined } | null {
  const answer = completedGroupAnswer(items)
  if (!answer) {
    return null
  }
  const full = quietBotResultText(answer.prose)
  return full ? { text: full.slice(-16_000), full, completedAt: answer.completedAt } : null
}

export function completedGroupAnswer(items: readonly AgentJournalRenderItem[]) {
  const turn = items.find((item) => item.body.kind === 'turn')
  if (turn?.body.kind !== 'turn' || turn.body.state !== 'completed') {
    return null
  }
  const outcome = readAgentJournalTurnOutcome(turn.body)
  if (outcome !== null && outcome !== 'success') {
    return null
  }
  const { prose, botProse } = structuredAgentSessionTurnReply(items, turn.itemId)
  return {
    prose: botProse,
    lastProse: prose,
    completedAt: turn.body.completedAt,
    hideableItemWake: outcome === 'success' && !turn.body.steered
  }
}
