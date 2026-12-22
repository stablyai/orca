import type {
  AgentSessionQueuedMessage,
  AgentSessionQueuePause
} from '../requests/agent-session-queued-message-wire'

/** The held cards the queue's pause stops; one queued after it still runs by itself. An older host
 *  doesn't say which, so there the pause stops them all. */
export function queuePausedIds(
  cards: readonly { messageId: string }[],
  messages:
    | readonly Pick<AgentSessionQueuedMessage, 'messageId' | 'state' | 'paused' | 'queuePaused'>[]
    | null,
  pause: AgentSessionQueuePause | null
): ReadonlySet<string> {
  const stopped = new Set(
    pause === null
      ? []
      : messages?.flatMap(({ messageId, state, paused, queuePaused }) =>
          state === 'waiting' && !paused && queuePaused !== false ? [messageId] : []
        )
  )
  return new Set(cards.flatMap(({ messageId }) => (stopped.has(messageId) ? [messageId] : [])))
}
