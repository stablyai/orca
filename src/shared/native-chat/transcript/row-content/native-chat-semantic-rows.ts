// Ids a live line's open reasoning block and its answer share, so one reply paints once around the fold.

import { nativeChatSemanticRowId } from '../../native-chat-types'
import type { NativeChatMessage } from '../../native-chat-types'

/** Provider row ids a reasoning block shares with its answer: while the live line discloses the
 *  open block, the block's row hides and so does the answer's, so the prose paints once (#64312). */
export function nativeChatSemanticRowIds(
  messages: readonly NativeChatMessage[]
): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const message of messages) {
    if (message.role === 'reasoning') {
      const shared = nativeChatSemanticRowId(message)
      // Only the `:reasoning` convention pairs a block with its answer; a bare id pairs with none.
      if (shared !== message.id) {
        ids.add(shared)
      }
    }
  }
  return ids
}
