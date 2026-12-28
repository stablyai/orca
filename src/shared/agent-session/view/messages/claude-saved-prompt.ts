import type { NativeChatBlock } from '../../../native-chat/native-chat-types'
import { dropClaudeLeadingSystemReminders } from '../../../agent-hook-listener/providers/claude/transcripts/claude-leading-system-reminder'
import { parseAgentJournalItemKey } from '../../journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../journal/agent-session-journal-types'
import { isKnownHarnessInjectedUserTurnText } from '../../journal/harness-injected-user-turns'

/** Chats imported before the decoder dropped reminders still store them. Undefined leaves the row alone; empty means nothing the user wrote. */
export function claudeSavedPromptBlocks(
  item: AgentJournalRenderItem
): NativeChatBlock[] | undefined {
  const { body } = item
  if (body.kind !== 'message' || body.role !== 'user' || body.origin || body.from || body.command) {
    return undefined
  }
  const [first] = body.blocks
  if (first?.type !== 'text' || !first.text.trimStart().startsWith('<system-reminder>')) {
    return undefined
  }
  const id = parseAgentJournalItemKey(item.itemId)
  if (
    !(id?.provider === 'claude' || (id?.provider === 'legacy' && id.agent === 'claude')) ||
    !isRootAgentJournalItem(item)
  ) {
    return undefined
  }
  const blocks = dropClaudeLeadingSystemReminders(body.blocks)
  const [head] = blocks
  return head?.type === 'text' && isKnownHarnessInjectedUserTurnText(head.text) ? [] : blocks
}
