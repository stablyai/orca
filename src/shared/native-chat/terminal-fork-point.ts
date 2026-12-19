import type { NativeChatMessage } from './native-chat-types'
import { isNativeChatProviderTurnStart } from './transcript/turns/native-chat-provider-turn-start'

type Row = Pick<NativeChatMessage, 'id' | 'role' | 'source' | 'blocks'>

/** Your prompt, or a turn the provider opened itself (Claude after a background task's hand-back). */
export function opensTerminalForkTurn(
  message: Pick<NativeChatMessage, 'role' | 'blocks'>
): boolean {
  return message.role === 'user' || isNativeChatProviderTurnStart(message)
}

/** The last transcript entry of the turn holding `id`, before the next turn opens: a fork copies the
 *  whole turn, tool calls and results after its last text included. */
export function terminalForkTurnEnd(messages: readonly Row[], id: string): string | undefined {
  const start = messages.findIndex((message) => message.id === id)
  if (start === -1) {
    return undefined
  }
  let end = id
  for (const message of messages.slice(start + 1)) {
    if (opensTerminalForkTurn(message)) {
      break
    }
    if (message.source === 'transcript') {
      end = message.id
    }
  }
  return end
}

/** The end of the turn before your message at `id`: what a fork from that message copies through. */
export function terminalForkPointBefore(messages: readonly Row[], id: string): string | undefined {
  const index = messages.findIndex((message) => message.id === id)
  if (index <= 0) {
    return undefined
  }
  return messages
    .slice(0, index)
    .findLast((message) => message.source === 'transcript' && message.role !== 'user')?.id
}
