import type {
  AgentStatusEntry,
  AgentStatusState,
  AgentType
} from '../agent-status/contracts/agent-status-types'
import {
  agentMainAgentVerdict,
  type AgentMainAgentVerdictSource
} from '../agent-status/lifecycle/agent-main-agent-verdict'
import type { NotificationDispatchRequest } from './notification-settings-types'

type AgentTurnRow = AgentMainAgentVerdictSource &
  Partial<
    Pick<
      AgentStatusEntry,
      'agentType' | 'prompt' | 'toolName' | 'toolInput' | 'lastAssistantMessage'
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
  | 'agentLastAssistantMessage'
> {
  // A title-derived state is named by that title's agent when no hook row names one.
  const agentType = row ? row.agentType : turnState ? titleAgentType : null
  const outcome = row ? agentMainAgentVerdict(row) : null
  return {
    ...(turnState ? { agentState: turnState } : {}),
    ...(agentType ? { agentType } : {}),
    ...(outcome ? { agentTurnOutcome: outcome } : {}),
    ...(row?.prompt ? { agentPrompt: row.prompt } : {}),
    ...(row?.toolName ? { agentToolName: row.toolName } : {}),
    ...(row?.toolInput ? { agentToolInput: row.toolInput } : {}),
    ...(row?.lastAssistantMessage ? { agentLastAssistantMessage: row.lastAssistantMessage } : {})
  }
}
