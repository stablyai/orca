import { boundJournalKeyComponent } from '../../../agent-session/journal/agent-session-journal-item-key'
import {
  nativeChatMessagesShareTranscriptRow,
  nativeChatSemanticRowId,
  type NativeChatMessage
} from '../../native-chat-types'

/** A system stand-in a bounded snapshot or append published for a row too large for its frame. */
export function isNativeChatOversizedPlaceholder(message: NativeChatMessage): boolean {
  const block = message.blocks.length === 1 ? message.blocks[0] : undefined
  return (
    message.role === 'system' &&
    block?.type === 'text' &&
    block.presentation === 'history-item-too-large'
  )
}

/** Bounded semantic identity shared by host placeholders and renderer reconciliation. */
export function nativeChatBoundedSemanticRowId(message: NativeChatMessage): string {
  return boundJournalKeyComponent(nativeChatSemanticRowId(message))
}

/** Whether an updated row belongs to the provider row a collapsed placeholder stands for. */
export function nativeChatRowMatchesOversizedPlaceholder(
  placeholder: NativeChatMessage,
  message: NativeChatMessage
): boolean {
  return (
    message.id === placeholder.id ||
    nativeChatMessagesShareTranscriptRow(placeholder, message) ||
    nativeChatBoundedSemanticRowId(message) === placeholder.id
  )
}
