import {
  getAgentRowPrimaryText,
  isOrcaDispatchPrompt
} from '../../agent-status/presentation/agent-row-primary-text'
import type { AiVaultSession } from '../contracts/ai-vault-types'
import { latestSessionConversationTurn } from './ai-vault-session-display'

// Only compact the list preview. The transcript, search evidence and copy action keep the original prompt.
export function sessionListPreview(session: AiVaultSession, title = session.title) {
  const turn = latestSessionConversationTurn(session)
  if (
    turn?.role !== 'user' ||
    session.subagentSource !== 'orca' ||
    !isOrcaDispatchPrompt(turn.text)
  ) {
    return turn
  }
  const task = getAgentRowPrimaryText({ prompt: turn.text })
  return { ...turn, text: task && task !== title.trim() ? task : null }
}
