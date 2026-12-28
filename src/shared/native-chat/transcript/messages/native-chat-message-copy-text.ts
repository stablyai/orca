import { isExactQuietMarker } from '../../../bot-quiet-result'
import type { NativeChatMessage } from '../../native-chat-types'
import { deriveNativeChatRowContent } from '../row-content/native-chat-row-content'
import { withoutSentImagePromptMarkers } from '../images/native-chat-sent-image-prompt-markers'
import { nativeChatBlocksInOwnWords } from '../pending-sends/native-chat-stopped-before-start'
import { withoutMountedNativeChatVisualDirectiveLines } from '../../visuals/native-chat-visual-markdown'

/** Copy omits mounted cards and preserves literal Markdown. */
export function nativeChatMessageCopyText(
  message: Pick<NativeChatMessage, 'role' | 'blocks'>,
  /** Orca's lines in the reader's words; without them, the stored text. */
  labels: { stopped?: string; nothingToReport?: string } = {}
): string {
  const { markdown } = deriveNativeChatRowContent(
    nativeChatBlocksInOwnWords(withoutSentImagePromptMarkers(message), labels.stopped)
  )
  if (labels.nothingToReport && message.role === 'assistant' && isExactQuietMarker(markdown)) {
    return labels.nothingToReport
  }
  return message.role === 'user' ? markdown : withoutMountedNativeChatVisualDirectiveLines(markdown)
}
