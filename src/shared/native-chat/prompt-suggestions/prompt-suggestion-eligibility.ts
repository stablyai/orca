import type { AgentJournalMessageItem } from '../../agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnLifecycle } from '../../agent-session/journal/agent-journal-turn-lifecycle'

export function extractUserMessagePlainText(message: AgentJournalMessageItem): string {
  const parts: string[] = []
  for (const block of message.blocks) {
    if (block.type === 'text' && block.text.trim()) {
      parts.push(block.text.trim())
    }
  }
  return parts.join('\n').trim()
}

export function isHumanPromptMessage(message: AgentJournalMessageItem): boolean {
  if (message.role !== 'user' || message.origin !== undefined || message.typedBy?.by === 'agent') {
    return false
  }
  if (message.from !== undefined || message.command !== undefined || message.sentAs === 'goal') {
    return false
  }
  const text = extractUserMessagePlainText(message)
  if (!text || text.startsWith('/')) {
    return false
  }
  return true
}

export function isEligibleSuggestionTurn(turn: AgentJournalTurnLifecycle): boolean {
  return (
    turn.state === 'completed' &&
    turn.outcome === 'success' &&
    !turn.endInferred &&
    !turn.originCallIds &&
    !turn.answeredTurnItemIds &&
    turn.originTurnItemId === undefined &&
    turn.steered !== true &&
    !!turn.userItemId
  )
}
