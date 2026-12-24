import type { NativeChatBlock } from '../../../native-chat/native-chat-types'
import { parseAgentJournalItemKey } from '../../journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../journal/agent-session-journal-types'
import { isKnownHarnessInjectedUserTurnText } from '../../journal/harness-injected-user-turns'

const OPEN = '<system-reminder>'
const CLOSE = '</system-reminder>'
const CLIPPED = /\n\[Orca: output truncated \u2014 \d+ bytes total, digest [0-9a-f]+\]$/

// Already imported Claude Desktop turns can have a clipped reminder before an intact prompt.
function afterReminders(text: string): string | null {
  while (text.trimStart().startsWith(OPEN)) {
    const end = text.indexOf(CLOSE)
    if (end === -1) {
      return CLIPPED.test(text) ? '' : null
    }
    text = text.slice(end + CLOSE.length).replace(/^(?:[ \t]*\r?\n)+/, '')
  }
  return text
}

/** Undefined leaves the original row alone. An empty array means no user content survived. */
export function claudeSavedPromptBlocks(
  item: AgentJournalRenderItem
): NativeChatBlock[] | undefined {
  const { body } = item
  if (body.kind !== 'message' || body.role !== 'user' || body.origin || body.from || body.command) {
    return undefined
  }
  const { blocks } = body
  const first = blocks[0]
  if (first?.type !== 'text' || !first.text.trimStart().startsWith(OPEN)) {
    return undefined
  }
  const id = parseAgentJournalItemKey(item.itemId)
  if (
    !(id?.provider === 'claude' || (id?.provider === 'legacy' && id.agent === 'claude')) ||
    !isRootAgentJournalItem(item) ||
    blocks.some((block) => block.type !== 'text' && block.type !== 'image-ref')
  ) {
    return undefined
  }

  for (const [index, block] of blocks.entries()) {
    if (block.type !== 'text') {
      return blocks.slice(index)
    }
    const text = afterReminders(block.text)
    if (text === null) {
      return []
    }
    const head = text.trimStart()
    if (!head) {
      continue
    }
    if (
      isKnownHarnessInjectedUserTurnText(head) ||
      head.startsWith('Task (from the session that started this one)')
    ) {
      return []
    }
    // Later blocks can be pasted logs containing the same tags.
    return text === block.text
      ? blocks.slice(index)
      : [{ ...block, text }, ...blocks.slice(index + 1)]
  }
  return []
}
