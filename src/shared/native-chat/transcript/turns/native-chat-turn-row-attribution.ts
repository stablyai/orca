import { agentJournalItemPosition } from '../../../agent-session/journal/agent-session-journal-position'
import type { AgentJournalRenderItem } from '../../../agent-session/journal/agent-session-journal-types'
import type { NativeChatMessage } from '../../native-chat-types'
import { NATIVE_CHAT_NARRATION_TOOLS_SUFFIX } from '../row-content/native-chat-narration'

/** Detached tool work keeps its source's journal position while gaining its own render identity. */
export function nativeChatTurnRowAttribution<T>(
  messages: readonly Pick<NativeChatMessage, 'id' | 'role' | 'journalPosition'>[],
  items: readonly AgentJournalRenderItem[],
  attribution: ReadonlyMap<string, T>
): ReadonlyMap<string, T> {
  const detached = messages.filter(
    (message) =>
      (message.role === 'tool' ||
        (message.role === 'assistant' &&
          message.id.endsWith(NATIVE_CHAT_NARRATION_TOOLS_SUFFIX))) &&
      message.journalPosition !== undefined &&
      !attribution.has(message.id)
  )
  if (detached.length === 0) {
    return attribution
  }
  const itemIds = new Set<string>()
  const sources = new Map<string, string | null>()
  for (const item of items) {
    itemIds.add(item.itemId)
    const { sequence, index } = agentJournalItemPosition(item)
    const position = `${sequence}:${index}`
    sources.set(position, sources.has(position) ? null : item.itemId)
  }
  let attributed: Map<string, T> | undefined
  for (const message of detached) {
    const position = message.journalPosition
    if (!position || itemIds.has(message.id)) {
      continue
    }
    const sourceId = sources.get(`${position.sequence}:${position.index}`)
    const value = sourceId ? attribution.get(sourceId) : undefined
    if (value !== undefined) {
      attributed ??= new Map(attribution)
      attributed.set(message.id, value)
    }
  }
  return attributed ?? attribution
}
