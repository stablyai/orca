import type {
  AgentSessionTurnActivity,
  AgentSessionTurnRetryActivity
} from '../../../agent-session/agent-session-wire'
import type { StructuredAgentHostClock } from '../../../agent-session/view/live-read/structured-agent-session-reducer'
import { formatNativeChatRetryLabel } from './native-chat-retry-status'
import { normalizePromptField } from '../../../agent-status/contracts/agent-status-field-normalization'
export type NativeChatTurnActivity = {
  kind: 'description'
  text: string
  retry?: AgentSessionTurnRetryActivity
}

const HOST_CLOCK_SKEW_THRESHOLD_MS = 1_000

/** Correct remote host wall-clock skew without introducing sub-second transport jitter. */
function retryInClientClock(
  retry: AgentSessionTurnRetryActivity,
  hostClock: StructuredAgentHostClock | null | undefined
): AgentSessionTurnRetryActivity {
  if (retry.retryAt === undefined || !hostClock) {
    return retry
  }
  const offsetMs = hostClock.receivedAt - hostClock.hostNow
  if (Math.abs(offsetMs) < HOST_CLOCK_SKEW_THRESHOLD_MS) {
    return retry
  }
  return { ...retry, retryAt: retry.retryAt + offsetMs }
}

function activityLine(text: string): string | null {
  let end = text.length
  while (end > 0) {
    const start = text.lastIndexOf('\n', end - 1) + 1
    const latest = text.slice(start, end).trim()
    if (latest) {
      return normalizePromptField(latest) || null
    }
    if (start === 0) {
      break
    }
    end = start - 1
  }
  return null
}

/** The live provider activity for this turn; callers provide the broad fallback.
 *  Journal rows are history, not the present, so none of them ever becomes this line. */
export function selectStructuredAgentTurnActivity(
  turnId: string | null,
  providerActivity?: AgentSessionTurnActivity | null,
  hostClock?: StructuredAgentHostClock | null
): NativeChatTurnActivity | null {
  if (!turnId || providerActivity?.turnId !== turnId) {
    return null
  }
  if (providerActivity.retry) {
    const retry = retryInClientClock(providerActivity.retry, hostClock)
    return {
      kind: 'description',
      text: activityLine(providerActivity.text) ?? formatNativeChatRetryLabel(retry),
      retry
    }
  }
  const text = activityLine(providerActivity.text)
  return text ? { kind: 'description', text } : null
}
