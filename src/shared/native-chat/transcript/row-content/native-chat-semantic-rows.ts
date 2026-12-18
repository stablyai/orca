// The answer row a live line's disclosed reasoning block shares, so one reply paints once around the fold.

import { nativeChatSemanticRowId } from '../../native-chat-types'
import type { NativeChatMessage } from '../../native-chat-types'

/** The answer id sharing the disclosed block's provider row id, or null when it shares none. Only
 *  the `:reasoning` convention pairs a block with its answer; a bare id pairs with none (#64312). */
export function nativeChatSharedAnswerRowId(
  messages: readonly NativeChatMessage[],
  liveReasoningId: string
): string | null {
  const block = messages.find((message) => message.id === liveReasoningId)
  if (!block || block.role !== 'reasoning') {
    return null
  }
  const shared = nativeChatSemanticRowId(block)
  return shared === block.id ? null : shared
}
