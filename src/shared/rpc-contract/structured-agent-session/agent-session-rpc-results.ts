import type { AgentSessionHistoryResult } from '../../agent-session/agent-session-wire'
import type { AgentSessionBackgroundTaskOutput } from '../../agent-session/background-tasks/background-task-output-file'
import type { AgentSessionWorkflowAgentTranscript } from '../../agent-session/background-tasks/agent-session-workflow-agent-transcript'
import type { AgentSessionAutoReviewApprovalResult } from '../../agent-session/requests/approvals/agent-session-auto-review-approval'
import type { AgentSessionItemResult } from '../../agent-session/view/agent-session-item-result'
import type { AgentSessionConversationOutline } from '../../agent-session/view/messages/agent-session-conversation-outline'
import type {
  AgentSessionReadVisualImageResult,
  AgentSessionReadVisualResult
} from './agent-session-visual-params'

export type AgentSessionRevealReply =
  | { ok: true; sessionId: string; workspaceId: string; agent: string; frameSeq?: number }
  | { ok: false; refusal: { code?: string; message?: string; details?: unknown } }

export type AgentSessionRpcResults = {
  'agentSession.acknowledgeAttention': { acknowledged: boolean }
  'agentSession.approveAutoReviewDenial': AgentSessionAutoReviewApprovalResult
  'agentSession.backgroundTaskOutput': AgentSessionBackgroundTaskOutput
  'agentSession.close': { ok: true }
  'agentSession.conversationOutline': AgentSessionConversationOutline
  'agentSession.history': AgentSessionHistoryResult
  'agentSession.item': AgentSessionItemResult
  'agentSession.readVisual': AgentSessionReadVisualResult
  'agentSession.readVisualImage': AgentSessionReadVisualImageResult
  'agentSession.regenerateName': { accepted: boolean }
  'agentSession.rename': { name: string | null; applied: boolean }
  'agentSession.reveal': AgentSessionRevealReply
  'agentSession.workflowAgentTranscript': AgentSessionWorkflowAgentTranscript
}
