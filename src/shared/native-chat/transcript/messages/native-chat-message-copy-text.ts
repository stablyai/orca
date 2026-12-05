import type { NativeChatMessage } from '../../native-chat-types'
import { deriveNativeChatRowContent } from '../row-content/native-chat-row-content'
import { withoutSentImagePromptMarkers } from '../images/native-chat-sent-image-prompt-markers'
import { nativeChatBlocksInOwnWords } from '../pending-sends/native-chat-stopped-before-start'
import { withoutNativeChatVisualDirectiveLines } from '../../visuals/native-chat-visual-directive'
import { parseOrcaUiActionMessage } from '../../cards/orca-ui-action-message'

/** What a message's Copy action copies: its words, less any agent visual lines or card action. */
export function nativeChatMessageCopyText(
  message: Pick<NativeChatMessage, 'role' | 'blocks'>,
  stoppedLabel?: string
): string {
  const { markdown } = deriveNativeChatRowContent(
    nativeChatBlocksInOwnWords(withoutSentImagePromptMarkers(message), stoppedLabel)
  )
  return message.role === 'user'
    ? (parseOrcaUiActionMessage(markdown)?.line ?? markdown)
    : withoutNativeChatVisualDirectiveLines(markdown)
}
