import type { StructuredAgentSessionQueuePublication } from '../requests/structured-agent-session-queue-publication-field'
import { structuredAgentSessionSendSwitchesAgent } from '../requests/structured-agent-session-send-delivery'

/** Working through the gap between turn end/Resume and the host's next queued send; a switch held by background tasks has no such gap. */
export function structuredAgentSessionQueueSendsNext(
  queue: StructuredAgentSessionQueuePublication,
  chat: { agent: string | undefined; isWorking: boolean; isMonitoring: boolean }
): boolean {
  const next = queue.nextQueuedMessageId
  if (next == null || chat.isWorking) {
    return false
  }
  return !(
    chat.isMonitoring &&
    queue.queuedMessages?.some(
      ({ messageId, targetAgent }) =>
        messageId === next && structuredAgentSessionSendSwitchesAgent(targetAgent, chat.agent)
    )
  )
}
