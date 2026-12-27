import type { NativeChatBlock } from '../../native-chat-types'

export const NATIVE_CHAT_NARRATION_PRESENTATION = 'narration'

function isNarration(block: NativeChatBlock): boolean {
  return block.type === 'text' && block.presentation === NATIVE_CHAT_NARRATION_PRESENTATION
}

/** Words to the person beside the work: shown as prose, but read past like a thought when choosing an answer. */
export function isNativeChatNarration(blocks: readonly NativeChatBlock[]): boolean {
  return blocks.length > 0 && blocks.every(isNarration)
}

export function withoutNativeChatNarration(
  blocks: readonly NativeChatBlock[]
): readonly NativeChatBlock[] {
  return blocks.some(isNarration) ? blocks.filter((block) => !isNarration(block)) : blocks
}
