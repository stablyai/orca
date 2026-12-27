import { nativeChatSemanticRowId, type NativeChatMessage } from '../native-chat-types'

/** New hosts expose the cursor; older messages retain their reasoning/answer id convention. */
export function nativeChatMessagesShareTranscriptRow(
  first: NativeChatMessage,
  second: NativeChatMessage
): boolean {
  if (typeof first.transcriptOffset === 'number' && typeof second.transcriptOffset === 'number') {
    return first.transcriptOffset === second.transcriptOffset
  }
  // Messages decoded from one JSONL line share its source order.
  return (
    (first.transcriptOrder !== undefined && first.transcriptOrder === second.transcriptOrder) ||
    (first.role === 'reasoning' &&
      second.role === 'assistant' &&
      nativeChatSemanticRowId(first) === second.id)
  )
}
