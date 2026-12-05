// Retry rows stay persisted in the journal for audit, workers, and older builds;
// native chat omits them from the transcript because the live turn activity line shows active retries.

import type { NativeChatMessage } from '../../native-chat-types'

export function isNativeChatProviderRetryRow(message: NativeChatMessage): boolean {
  const block = message.blocks.length === 1 ? message.blocks[0] : undefined
  return (
    message.role === 'system' &&
    block?.type === 'text' &&
    block.failure?.kind === 'providerRetrying'
  )
}

export function omitProviderRetryRows(
  messages: readonly NativeChatMessage[]
): readonly NativeChatMessage[] {
  return messages.some(isNativeChatProviderRetryRow)
    ? messages.filter((message) => !isNativeChatProviderRetryRow(message))
    : messages
}
