import type {
  AgentStatusEntry,
  AgentStatusState,
  AgentType
} from '../agent-status/contracts/agent-status-types'
import {
  agentMainAgentVerdict,
  type AgentMainAgentVerdictSource
} from '../agent-status/lifecycle/agent-main-agent-verdict'
import { parseAskFromStatus } from '../native-chat/input/native-chat-ask'
import { parseNativeChatApprovalEnvelope } from '../native-chat/input/approvals/native-chat-approval-envelope'
import type { AgentSessionStatusSummary } from '../agent-session/agent-session-wire'
import type { NotificationDispatchRequest } from './notification-settings-types'

type AgentTurnRow = AgentMainAgentVerdictSource &
  Partial<
    Pick<
      AgentStatusEntry,
      | 'agentType'
      | 'prompt'
      | 'toolName'
      | 'toolInput'
      | 'interactivePrompt'
      | 'lastAssistantMessage'
    >
  >

/** A terminal agent completion's agent fields, from the turn state attention decided on (`withApprovalTitle`). */
export function agentTurnNotificationFields(
  row: AgentTurnRow | undefined,
  turnState: AgentStatusState | undefined,
  titleAgentType: AgentType | null
): Pick<
  NotificationDispatchRequest,
  | 'agentState'
  | 'agentType'
  | 'agentTurnOutcome'
  | 'agentPrompt'
  | 'agentToolName'
  | 'agentToolInput'
  | 'agentPendingPrompt'
  | 'agentLastAssistantMessage'
> {
  // A title-derived state is named by that title's agent when no hook row names one.
  const agentType = row ? row.agentType : turnState ? titleAgentType : null
  const outcome = row ? agentMainAgentVerdict(row) : null
  const pendingPrompt = row ? agentPendingPrompt(row) : undefined
  return {
    ...(turnState ? { agentState: turnState } : {}),
    ...(agentType ? { agentType } : {}),
    ...(outcome ? { agentTurnOutcome: outcome } : {}),
    ...(row?.prompt ? { agentPrompt: row.prompt } : {}),
    ...(row?.toolName ? { agentToolName: row.toolName } : {}),
    ...(row?.toolInput ? { agentToolInput: row.toolInput } : {}),
    ...(pendingPrompt ? { agentPendingPrompt: pendingPrompt } : {}),
    ...(row?.lastAssistantMessage ? { agentLastAssistantMessage: row.lastAssistantMessage } : {})
  }
}

// The row's own wait only: an approval title over a settled row would name its finished tool.
function agentPendingPrompt(row: AgentTurnRow): NotificationDispatchRequest['agentPendingPrompt'] {
  if (row.state !== 'blocked' && row.state !== 'waiting') {
    return undefined
  }
  const question = parseAskFromStatus(row.interactivePrompt, row.toolName)?.questions.find(
    (ask) => ask.question.trim().length > 0
  )?.question
  if (question) {
    return { question }
  }
  // The envelope proves a live approval; its summary can be raw JSON, so the preview comes from the row.
  const approval = parseNativeChatApprovalEnvelope(row.interactivePrompt)
  return approval && approval.tool === row.toolName && row.toolInput
    ? { approval: true }
    : undefined
}

/** Names the question a chat waits on, from its host status. An approval adds nothing: its
 *  `awaitsApproval.tool` is a prompt title for most providers, not a tool name. */
export function agentSessionPendingQuestionFields(
  summary: Pick<AgentSessionStatusSummary, 'awaitsBlockingQuestion'> | undefined
): Pick<NotificationDispatchRequest, 'agentPendingPrompt'> {
  const question = summary?.awaitsBlockingQuestion?.text
  return question ? { agentPendingPrompt: { question } } : {}
}
