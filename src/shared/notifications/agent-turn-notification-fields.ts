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
import { sayNativeChatApprovalEnglish } from '../native-chat/input/native-chat-interactive-prompt'
import type { AgentSessionStatusSummary } from '../agent-session/agent-session-wire'
import type { NotificationDispatchRequest } from './notification-settings-types'

type AgentTurnRow = AgentMainAgentVerdictSource &
  Partial<
    Pick<
      AgentStatusEntry,
      | 'stateStartedAt'
      | 'turnEndedAt'
      | 'turnEndDisposition'
      | 'agentType'
      | 'prompt'
      | 'toolName'
      | 'toolInput'
      | 'interactivePrompt'
      | 'lastAssistantMessage'
      | 'lastAssistantMessageIsToolOutput'
    >
  > & { turnCompletedAt?: number }

/** A terminal agent completion's agent fields, from the turn state attention decided on (`withApprovalTitle`). */
export function agentTurnNotificationFields(
  row: AgentTurnRow | undefined,
  turnState: AgentStatusState | undefined,
  titleAgentType: AgentType | null
): Pick<
  NotificationDispatchRequest,
  | 'agentState'
  | 'agentAttentionAt'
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
  // A failed turn's own error carries the tool-output mark too.
  const lastMessage =
    row?.lastAssistantMessageIsToolOutput && !(row.state === 'done' && outcome === 'failure')
      ? undefined
      : row?.lastAssistantMessage
  // Consecutive stops can share a done state clock. Only a turn-end stamp identifies the finish.
  let agentAttentionAt: number | undefined
  if (row?.state === 'done' && turnState === 'done') {
    agentAttentionAt =
      row.turnCompletedAt ?? (row.turnEndDisposition === 'ambiguous' ? undefined : row.turnEndedAt)
  } else if (row?.state === 'blocked' || row?.state === 'waiting') {
    agentAttentionAt = row.stateStartedAt
  }
  return {
    ...(turnState ? { agentState: turnState } : {}),
    ...(agentAttentionAt ? { agentAttentionAt } : {}),
    ...(agentType ? { agentType } : {}),
    ...(outcome ? { agentTurnOutcome: outcome } : {}),
    ...(row?.prompt ? { agentPrompt: row.prompt } : {}),
    ...(row?.toolName ? { agentToolName: row.toolName } : {}),
    ...(row?.toolInput ? { agentToolInput: row.toolInput } : {}),
    ...(pendingPrompt ? { agentPendingPrompt: pendingPrompt } : {}),
    ...(lastMessage ? { agentLastAssistantMessage: lastMessage } : {})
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
  if (!approval || approval.tool !== row.toolName) {
    return undefined
  }
  if (approval.tool === 'ExitPlanMode') {
    // The summary is the tool input as JSON cut short, so it can't be parsed; the first heading is near its start.
    const heading = /(?:"plan":"|\\n)#{1,6} +((?:[^"\\]|\\["\\])+)/.exec(
      approval.summary ?? ''
    )?.[1]
    return { plan: heading?.replace(/\\(.)/g, '$1') ?? '' }
  }
  return row.toolInput ? { approval: true } : undefined
}

/** Names the question or plan a chat waits on, from its host status. Other approvals add nothing: their
 *  `awaitsApproval.tool` is a prompt title for most providers, not a tool name. */
export function agentSessionPendingQuestionFields(
  summary: Partial<AgentSessionStatusSummary> | undefined,
  edge: { type: 'completion' } | { type: 'prompt'; prompt: { promptId: string } }
): Pick<NotificationDispatchRequest, 'agentPendingPrompt'> {
  const question = summary?.awaitsBlockingQuestion?.text
  if (question) {
    return { agentPendingPrompt: { question } }
  }
  // `awaitsApproval` is the first pending prompt; a later one alerts on its own.
  if (edge.type === 'prompt' && edge.prompt.promptId !== summary?.pendingPromptIds?.[0]) {
    return {}
  }
  const approval = summary?.awaitsApproval
  return approval?.tool === sayNativeChatApprovalEnglish('planReviewTitle')
    ? { agentPendingPrompt: { plan: approval.input ?? '' } }
    : {}
}
