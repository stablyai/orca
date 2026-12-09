import type { NativeChatBlock } from '../../native-chat-types'

export const NATIVE_CHAT_NARRATION_PRESENTATION = 'narration'
export const NATIVE_CHAT_NARRATION_TOOLS_SUFFIX = ':narration-tools'

function isNarration(block: NativeChatBlock): boolean {
  return block.type === 'text' && block.presentation === NATIVE_CHAT_NARRATION_PRESENTATION
}

export function nativeChatNarrationKind(
  blocks: readonly NativeChatBlock[]
): 'only' | 'mixed' | null {
  if (!blocks.some(isNarration)) {
    return null
  }
  return blocks.some(
    (block) => block.type === 'image-ref' || (block.type === 'text' && !isNarration(block))
  )
    ? 'mixed'
    : 'only'
}
