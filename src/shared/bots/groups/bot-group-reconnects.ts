import { agentJournalItemSubagentId } from '../../agent-session/journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../agent-session/journal/agent-session-journal-types'
import type { NativeChatMessage } from '../../native-chat/native-chat-types'
import { isNativeChatProviderRetryRow } from '../../native-chat/transcript/notices/native-chat-provider-retry-runs'

function reconnectStep(message: NativeChatMessage): 'retry' | 'fallback' | null {
  const block = message.blocks.length === 1 ? message.blocks[0] : undefined
  if (
    message.role !== 'system' ||
    block?.type !== 'text' ||
    block.tone !== 'warning' ||
    block.presentation ||
    block.contextClear ||
    block.orcaStop ||
    block.providerFrame?.provider !== 'codex'
  ) {
    return null
  }
  if (block.providerFrame.kind === 'notification:error' && isNativeChatProviderRetryRow(message)) {
    const detail = block.failure?.detail
    const match =
      detail?.audience === 'person' &&
      /^Reconnecting\.\.\. ([1-9]\d*)\/([1-9]\d*)\.?$/.exec(detail.text)
    return match && Number.isSafeInteger(Number(match[2])) && Number(match[1]) <= Number(match[2])
      ? 'retry'
      : null
  }
  if (
    !block.failure &&
    block.providerFrame.kind === 'notification:warning' &&
    /^Falling back from WebSockets to HTTPS transport\.(?:[ \n]request timed out\.?)?$/.test(
      block.text
    )
  ) {
    return 'fallback'
  }
  return null
}

// Group turns have no separate live retry line. Keep the newest card and its original Details.
export function withLatestBotGroupReconnects(
  rows: readonly NativeChatMessage[],
  items: readonly AgentJournalRenderItem[],
  agent: string
): readonly NativeChatMessage[] {
  if (agent !== 'codex' || !rows.some(isNativeChatProviderRetryRow)) {
    return rows
  }

  const scopes = new Map(items.map((item) => [item.itemId, item.turnScope]))
  const messages: NativeChatMessage[] = []
  let inRun = false
  for (const message of rows) {
    const step = reconnectStep(message)
    const previous = messages.at(-1)
    if (inRun && step && previous) {
      const before = scopes.get(previous.id)
      const scope = scopes.get(message.id)
      if (
        agentJournalItemSubagentId(previous) === agentJournalItemSubagentId(message) &&
        previous.attempt === message.attempt &&
        before?.kind === scope?.kind &&
        (before?.kind !== 'turn' ||
          (scope?.kind === 'turn' && before.turnItemId === scope.turnItemId))
      ) {
        messages[messages.length - 1] = message
        continue
      }
    }
    messages.push(message)
    inRun = step === 'retry'
  }
  return messages
}
