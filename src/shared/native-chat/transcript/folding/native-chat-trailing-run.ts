// A tool run remains live until a later row from the same agent speaks or acts beyond it.

import { isToolCallBlock, type NativeChatMessage } from '../../native-chat-types'
import { isNativeChatOrcaCard } from '../../native-chat-orca-card'
import { isNativeChatThought } from '../row-content/native-chat-narration'
import { deriveNativeChatRowContent } from '../row-content/native-chat-row-content'
import type { NativeChatResolvedPrompt } from '../../input/questions/native-chat-resolution-receipt'

/** Whether a row moves its agent past the run above it. An approval's receipt
 *  decides a call of that run, which then runs, so it does not. */
export function nativeChatRowSpeaksOrActs(
  message: NativeChatMessage,
  rendersProse: boolean,
  receipts: ReadonlyMap<string, NativeChatResolvedPrompt>
): boolean {
  return (
    !isNativeChatOrcaCard(message) &&
    message.role !== 'user' &&
    !isNativeChatThought(message) &&
    receipts.get(message.id)?.kind !== 'approval' &&
    (rendersProse || message.blocks.some(isToolCallBlock))
  )
}

export function nativeChatRowRendersProse(message: NativeChatMessage): boolean {
  const content = deriveNativeChatRowContent(message.blocks)
  return content.hasText || content.hasImages
}
