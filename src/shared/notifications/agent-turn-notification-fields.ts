import type {
  AgentStatusEntry,
  AgentStatusState,
  AgentType
} from '../agent-status/contracts/agent-status-types'
import type { ProgramStatusFacet } from '../program-status/facet'
import {
  agentMainAgentVerdict,
  type AgentMainAgentVerdictSource
} from '../agent-status/lifecycle/agent-main-agent-verdict'
import { isAskUserQuestionTool } from '../agent-status/lifecycle/agent-question-answered-intent'
import { isTransientAuthBlockStatus } from '../agent-status/lifecycle/agent-transitions'
import { parseAskFromStatus } from '../native-chat/input/native-chat-ask'
import { parseNativeChatApprovalEnvelope } from '../native-chat/input/approvals/native-chat-approval-envelope'
import type { AgentSessionStatusSummary } from '../agent-session/agent-session-wire'
import type { NotificationDispatchRequest } from './notification-settings-types'

export type TerminalPendingPromptKind = 'question' | 'approval' | 'attention'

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
  > & { turnCompletedAt?: number; programStatus?: ProgramStatusFacet | null }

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

type ParsedTerminalPendingPrompt =
  | { kind: 'question'; question?: string }
  | { kind: 'approval'; hasToolInput: boolean }
  | { kind: 'attention' }

function parseTerminalPendingPrompt(
  row: Pick<
    AgentTurnRow,
    'state' | 'toolName' | 'toolInput' | 'interactivePrompt' | 'programStatus'
  >
): ParsedTerminalPendingPrompt | null {
  if (row.state !== 'blocked' && row.state !== 'waiting') {
    return null
  }
  if (isTransientAuthBlockStatus(row)) {
    return { kind: 'attention' }
  }
  const question = parseAskFromStatus(row.interactivePrompt, row.toolName)?.questions.find(
    (ask) => ask.question.trim().length > 0
  )?.question
  if (question) {
    return { kind: 'question', question }
  }
  if (isAskUserQuestionTool(row.toolName)) {
    return { kind: 'question' }
  }
  const approval = parseNativeChatApprovalEnvelope(row.interactivePrompt)
  if (approval !== null) {
    return {
      kind: 'approval',
      hasToolInput: Boolean(approval.tool === row.toolName && row.toolInput)
    }
  }
  return { kind: 'attention' }
}

/** Pure, content-free classification of a waiting/blocked terminal row: question, proven approval, or general attention. */
export function classifyTerminalPendingPrompt(
  row: Pick<AgentTurnRow, 'state' | 'toolName' | 'interactivePrompt' | 'programStatus'>
): TerminalPendingPromptKind | null {
  return parseTerminalPendingPrompt(row)?.kind ?? null
}

// The row's own wait only: an approval title over a settled row would name its finished tool.
function agentPendingPrompt(row: AgentTurnRow): NotificationDispatchRequest['agentPendingPrompt'] {
  const parsed = parseTerminalPendingPrompt(row)
  if (parsed?.kind === 'question' && parsed.question) {
    return { question: parsed.question }
  }
  // The envelope proves a live approval; its summary can be raw JSON, so the preview comes from the row.
  return parsed?.kind === 'approval' && parsed.hasToolInput ? { approval: true } : undefined
}

/** Names the question a chat waits on, from its host status. An approval adds nothing: its
 *  `awaitsApproval.tool` is a prompt title for most providers, not a tool name. */
export function agentSessionPendingQuestionFields(
  summary: Pick<AgentSessionStatusSummary, 'awaitsBlockingQuestion'> | undefined
): Pick<NotificationDispatchRequest, 'agentPendingPrompt'> {
  const question = summary?.awaitsBlockingQuestion?.text
  return question ? { agentPendingPrompt: { question } } : {}
}
