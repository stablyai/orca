import type {
  AgentSessionQueuedMessage,
  AgentSessionQueuePause
} from '../requests/agent-session-queued-message-wire'

/** Whether the queue's pause holds this one message: one queued after it still runs by itself. An
 *  older host doesn't say, so its pause holds them all. */
export function queuePauseHoldsMessage(
  messages: readonly Pick<AgentSessionQueuedMessage, 'messageId' | 'queuePaused'>[] | null,
  pause: AgentSessionQueuePause | null,
  messageId: string
): boolean {
  return (
    pause !== null &&
    (messages?.some(
      (message) => message.messageId === messageId && message.queuePaused !== false
    ) ??
      false)
  )
}
