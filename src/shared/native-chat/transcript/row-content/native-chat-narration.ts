import type { NativeChatMessage } from '../../native-chat-types'

export const NATIVE_CHAT_NARRATION_PRESENTATION = 'narration'

/** Words to the person beside the work: stored as reasoning so no reader takes them for an answer, but drawn as prose. */
export function isNativeChatNarration(
  message: Pick<NativeChatMessage, 'role' | 'blocks'>
): boolean {
  return (
    message.role === 'reasoning' &&
    message.blocks.length > 0 &&
    message.blocks.every(
      (block) => block.type === 'text' && block.presentation === NATIVE_CHAT_NARRATION_PRESENTATION
    )
  )
}

/** Whether a row draws as the agent's own prose, where its visual lines are cards. */
export function isNativeChatAgentProse(
  message: Pick<NativeChatMessage, 'role' | 'blocks'>
): boolean {
  return message.role === 'assistant' || isNativeChatNarration(message)
}

/** Whether a row draws as a thought. */
export function isNativeChatThought(message: Pick<NativeChatMessage, 'role' | 'blocks'>): boolean {
  return message.role === 'reasoning' && !isNativeChatNarration(message)
}
