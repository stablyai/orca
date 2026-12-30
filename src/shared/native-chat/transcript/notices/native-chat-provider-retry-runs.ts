// Keep every retry in the journal: hide root retries shown on the live line, and collapse the rest per agent run.

import { agentJournalItemSubagentId } from '../../../agent-session/journal/agent-session-journal-producer'
import type { NativeChatMessage } from '../../native-chat-types'
import { isNativeChatContextClear } from '../../../agent-session/conversation-context/agent-session-context-clear'

export function isNativeChatProviderRetryRow(message: NativeChatMessage): boolean {
  const block = message.blocks.length === 1 ? message.blocks[0] : undefined
  return (
    message.role === 'system' &&
    block?.type === 'text' &&
    block.failure?.kind === 'providerRetrying'
  )
}

/** What the agent reported for the retry it is on, newest first: only the open turn's end is read. */
export function latestProviderRetryReport(
  messages: readonly NativeChatMessage[]
): string | undefined {
  const row = messages.findLast(
    (message) => message.role === 'user' || isNativeChatProviderRetryRow(message)
  )
  const block = row?.blocks[0]
  return block?.type === 'text' ? block.failure?.detail?.text : undefined
}

function isHiddenLiveProviderRetryRow(message: NativeChatMessage): boolean {
  const block = message.blocks[0]
  return (
    block?.type === 'text' &&
    block.liveRetryShown === true &&
    agentJournalItemSubagentId(message) === null
  )
}

/** Track runs per agent: hide root retries shown on the live activity line and collapse remaining runs to their latest row. */
export function collapseProviderRetryRuns(
  messages: readonly NativeChatMessage[]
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
    if (isHiddenLiveProviderRetryRow(message)) {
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
