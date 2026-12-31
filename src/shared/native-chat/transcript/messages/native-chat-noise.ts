import { isKnownHarnessInjectedUserTurnText } from '../../../agent-session/journal/harness-injected-user-turns'
import { isTextBlock, type NativeChatMessage } from '../../native-chat-types'
import { isNativeChatOrcaCard } from '../../native-chat-orca-card'
import { isNativeChatProviderTurnStart } from '../turns/native-chat-provider-turn-start'

/** Harness-injected user/system turns are transport machinery, not conversation. */
export function isNoiseMessage(message: NativeChatMessage): boolean {
  if (isNativeChatOrcaCard(message) || isNativeChatProviderTurnStart(message)) {
    return false
  }
  if (message.role !== 'user' && message.role !== 'system') {
    return false
  }
  const blocks = message.blocks
  let firstText: string | undefined
  let combinedText: string | undefined
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i]
    if (block.type === 'tool-call' || block.type === 'tool-result') {
      return false
    }
    if (isTextBlock(block)) {
      if (firstText === undefined) {
        firstText = block.text
      } else {
        combinedText = (combinedText ?? firstText) + block.text
      }
    }
  }
  const raw = combinedText ?? firstText
  if (!raw) {
    return false
  }
  return isKnownHarnessInjectedUserTurnText(raw.trim())
}

export function stripNoiseMessages(messages: readonly NativeChatMessage[]): NativeChatMessage[] {
  // Keep restart sends as turn boundaries through folding. Only their status draws.
  const kept: NativeChatMessage[] = []
  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i]
    if (!message.restartContinuation && !isNoiseMessage(message)) {
      kept.push(message)
    }
  }
  return kept
}
