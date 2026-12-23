import type { NativeChatMessage } from '../../native-chat/native-chat-types'
import { nativeChatMessageCopyText } from '../../native-chat/transcript/messages/native-chat-message-copy-text'

/** What a voice turn sent: its words, and the newest user message the transcript held at the time. */
export type VoiceCallTurnSent = { text: string; after: string | null }

export type VoiceCallTurnReplies = {
  /** The assistant's rows answering the turn, never empty. */
  replies: NativeChatMessage[]
  /** A newer message reached the agent, so these can't grow. */
  closed: boolean
}

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim()

export function lastUserMessageId(messages: readonly NativeChatMessage[]): string | null {
  return messages.findLast((message) => message.role === 'user')?.id ?? null
}

// Still waiting for the agent, so it starts and ends no turn.
function waiting(message: NativeChatMessage): boolean {
  return message.queued === true || message.pendingSend === 'queued' || message.unsent === true
}

/**
 * The replies to this turn's own message, never an earlier turn's or another sender's. Null until
 * the sent message has reached the agent and something answers it.
 */
export function voiceCallTurnReplies(
  messages: readonly NativeChatMessage[],
  turn: VoiceCallTurnSent
): VoiceCallTurnReplies | null {
  // A trimmed history can drop the anchor; the text match below still has to hold.
  const anchor = messages.findIndex((message) => message.id === turn.after)
  const said = collapse(turn.text)
  const started = (message: NativeChatMessage): boolean =>
    message.role === 'user' && !waiting(message)
  const sent = messages.findIndex(
    (message, index) =>
      index > anchor && started(message) && collapse(nativeChatMessageCopyText(message)) === said
  )
  if (sent === -1) {
    return null
  }
  const later = messages.slice(sent + 1)
  const next = later.findIndex(started)
  const replies = (next === -1 ? later : later.slice(0, next)).filter(
    (message) => message.role === 'assistant'
  )
  return replies.length > 0 ? { replies, closed: next !== -1 } : null
}
