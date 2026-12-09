import type { AgentSessionStatusSummary } from '../agent-session/agent-session-wire'
import type { NotificationDispatchRequest } from './notification-settings-types'

type AgentSessionPendingFields = Pick<
  NotificationDispatchRequest,
  'agentPendingPrompt' | 'agentToolName' | 'agentToolInput'
>

/** What a blocked native chat waits on, from the host summary's awaited-prompt facts — the
 *  structured lane has no hook row carrying an `interactivePrompt` envelope for
 *  `agentTurnNotificationFields` to parse. */
export function agentSessionPendingFields(
  summary: AgentSessionStatusSummary | undefined
): AgentSessionPendingFields {
  if (summary?.status !== 'attention') {
    return {}
  }
  if (summary.awaitsBlockingQuestion?.text) {
    return { agentPendingPrompt: { question: summary.awaitsBlockingQuestion.text } }
  }
  const approval = summary.awaitsApproval
  if (!approval) {
    return {}
  }
  return {
    agentPendingPrompt: { approval: true },
    agentToolName: approval.tool,
    ...(approval.input ? { agentToolInput: approval.input } : {})
  }
}
