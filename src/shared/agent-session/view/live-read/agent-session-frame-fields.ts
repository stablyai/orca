import type { AgentSessionCurrentRequestsMarker } from '../../requests/agent-session-current-requests-wire'
import type { AgentSessionQueuePublicationFields } from '../../requests/agent-session-queued-message-wire'

/** Published-frame host wall clock (epoch ms per AgentSessionHistoryPage) and queuedMessages companions. */
export type AgentSessionFrameFields = {
  /** One-based delivery number within this subscription, including journal-neutral frames. */
  frameSequence?: number
  commandsChanged?: true
  hostNow?: number
  /** Version of the independent current-request read; absent from older hosts. */
  currentRequests?: AgentSessionCurrentRequestsMarker
} & AgentSessionQueuePublicationFields

/** Old hosts omit numbering on every frame. Once numbered, each delivery must follow its predecessor. */
export function orderedSubscriptionFrames(): (sequence: number | undefined) => boolean {
  let expected = 1
  return (sequence) => {
    if (sequence === undefined) {
      return expected === 1
    }
    if (sequence !== expected) {
      return false
    }
    expected++
    return true
  }
}
