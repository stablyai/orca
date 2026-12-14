import type { NativeChatMessage } from '../../native-chat-types'

/** A system stand-in a bounded snapshot or append published for a row too large for its frame. */
export function isNativeChatOversizedPlaceholder(message: NativeChatMessage): boolean {
  const block = message.blocks.length === 1 ? message.blocks[0] : undefined
  return (
    message.role === 'system' &&
    block?.type === 'text' &&
    block.presentation === 'history-item-too-large'
  )
}
