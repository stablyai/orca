import type { ChatMoveFile, ChatMoveAnswer, ChatMoveIdentity } from '../chat-move/chat-move-params'
import type {
  AgentSessionAttachResult,
  AgentSessionCancelResult,
  AgentSessionCommandsResult,
  AgentSessionContinuationContext,
  AgentSessionHistoryResult,
  AgentSessionModelCatalogResult,
  AgentSessionMutationResult,
  AgentSessionOptionResult,
  AgentSessionPromptResult,
  AgentSessionSendResult,
  AgentSessionTargetSelectionResult
} from '../../agent-session/agent-session-wire'
import type {
  AgentSessionAttachmentUploadCommitResult,
  AgentSessionAttachmentUploadStartResult
} from '../../agent-session/agent-session-attachments'
import type { AgentSessionBackgroundTaskOutput } from '../../agent-session/background-tasks/background-task-output-file'
import type { AgentSessionWorkflowAgentTranscript } from '../../agent-session/background-tasks/agent-session-workflow-agent-transcript'
import type { OrcaChatDeleteResult } from '../../agent-session/chat-deletion/orca-chat-delete'
import type { AgentSessionConversationCommandResult } from '../../agent-session/conversation-context/agent-session-conversation-command'
import type { AgentSessionAccountUsage } from '../../agent-session/lifecycle/accounts/agent-session-account-usage'
import type { AgentSessionSignInEnv } from '../../agent-session/lifecycle/launch/agent-session-setup-commands'
import type { StructuredAgentCreateSupportReason } from '../../agent-session/lifecycle/operations/structured-agent-create-support-reply'
import type {
  AgentSessionRestartContinued,
  AgentSessionRestartFailure,
  AgentSessionRestartOffer
} from '../../agent-session/lifecycle/resume/agent-session-restart-offer'
import type {
  AgentSessionRewindCheckpointAvailability,
  AgentSessionRewindResult
} from '../../agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionMcpResult } from '../../agent-session/options/protocol/agent-session-mcp'
import type { AgentSessionOptionsResult } from '../../agent-session/options/protocol/agent-session-options-result'
import type { AgentSessionCurrentRequestsPiece } from '../../agent-session/requests/agent-session-current-requests-wire'
import type {
  AgentSessionQueuedMessageDeleteResult,
  AgentSessionQueuedMessageEditHoldResult,
  AgentSessionQueuedMessageMoveResult,
  AgentSessionQueuedMessagesResumeResult,
  AgentSessionQueuedMessagesSendAllResult,
  AgentSessionQueuedMessageUpdateResult
} from '../../agent-session/requests/agent-session-queued-message-wire'
import type { AgentSessionAutoReviewApprovalResult } from '../../agent-session/requests/approvals/agent-session-auto-review-approval'
import type { AgentSessionThreadGoalResult } from '../../agent-session/thread-goals/agent-session-thread-goal-wire'
import type { AgentSessionItemResult } from '../../agent-session/view/agent-session-item-result'
import type { AgentSessionConversationOutline } from '../../agent-session/view/messages/agent-session-conversation-outline'
import type { AttachmentTextChunk } from '../../attachment-text/attachment-text-source'
import type { RuntimeFilePreviewResult } from '../../file-content/runtime-file-read'
import type { NativeChatFindResult } from '../../native-chat/find/native-chat-session-find'
import type {
  AgentSessionReadVisualImageResult,
  AgentSessionReadVisualResult
} from './agent-session-visual-params'
import type {
  AgentSessionMcpAppCallToolResult,
  AgentSessionMcpAppDocumentResult,
  AgentSessionMcpAppModelContextResult,
  AgentSessionMcpAppReadResourceResult
} from './structured-agent-session-mcp-app-params'
import type {
  EarlierOperationsResult,
  SendRecordedResult
} from './structured-agent-session-send-recorded-params'

export type AgentSessionRevealReply =
  | {
      ok: true
      sessionId: string
      workspaceId: string
      agent: string
      readable?: boolean
      frameSeq?: number
    }
  | { ok: false; refusal: { code?: string; message?: string; details?: unknown } }

/** `failed`: acted-on offers whose agent did not carry on; an older host omits it. */
export type AgentSessionRestartOffersReply = {
  sessions: AgentSessionRestartOffer[]
  failed?: AgentSessionRestartFailure[]
}

export type AgentSessionRpcResults = {
  'chatMove.lock': { state: 'locked' | 'moved' }
  'chatMove.finish': { state: 'moved' | 'released' }
  'chatMove.decision': ChatMoveIdentity & { answer: ChatMoveAnswer }
  'chatMove.cancel': ChatMoveIdentity & { answer: ChatMoveAnswer }
  'chatMove.create': ChatMoveIdentity & { answer: ChatMoveAnswer }
  'chatMove.pack': {
    proof?: string
    file: ChatMoveFile
    epoch: string
    sequence: number
    cleared: boolean
    installationId: string
  }
  'chatMove.readChunk': { data: string }
  'chatMove.stageChunk': { size: number }
  'chatMove.discard': Record<string, never>
  'agentSession.accountUsage': AgentSessionAccountUsage
  'agentSession.acknowledgeAttention': { acknowledged: boolean }
  'agentSession.adoptCodexThreadNames': Record<string, never>
  'agentSession.approveAutoReviewDenial': AgentSessionAutoReviewApprovalResult
  'agentSession.backgroundCommand': { command: string | null }
  'agentSession.backgroundTaskOutput': AgentSessionBackgroundTaskOutput
  'agentSession.cancel': AgentSessionMutationResult<AgentSessionCancelResult>
  'agentSession.cancelUsageLimitContinue': { ok: true }
  'agentSession.close': { ok: true }
  'agentSession.commands': AgentSessionCommandsResult
  'agentSession.continuationContext': AgentSessionContinuationContext
  'agentSession.continueInterrupted': {
    sessionId: string
    outcome: AgentSessionRestartContinued['outcome'] | 'superseded'
    reason?: string
  }
  'agentSession.conversationCommand': AgentSessionMutationResult<AgentSessionConversationCommandResult>
  'agentSession.conversationOutline': AgentSessionConversationOutline
  'agentSession.create': AgentSessionMutationResult<AgentSessionAttachResult>
  'agentSession.createSupport': {
    supported: boolean
    /** `hostUnsupported`: the agent's terminal transcript cannot move into a chat there. */
    reason?: StructuredAgentCreateSupportReason | 'hostUnsupported'
    seedOptions?: Record<string, string>
  }
  'agentSession.currentRequests': AgentSessionCurrentRequestsPiece
  'agentSession.delete': OrcaChatDeleteResult
  'agentSession.earlierOperations': EarlierOperationsResult
  'agentSession.find': NativeChatFindResult
  'agentSession.history': AgentSessionHistoryResult
  'agentSession.hold': { held: true }
  'agentSession.item': AgentSessionItemResult
  'agentSession.liveTextShown': { ok: true }
  'agentSession.mcp': AgentSessionMcpResult
  'agentSession.mcpAppCallTool': AgentSessionMcpAppCallToolResult
  'agentSession.mcpAppDocument': AgentSessionMcpAppDocumentResult
  'agentSession.mcpAppReadResource': AgentSessionMcpAppReadResourceResult
  'agentSession.mcpAppSetModelContext': AgentSessionMcpAppModelContextResult
  'agentSession.modelCatalog': AgentSessionModelCatalogResult
  'agentSession.options': AgentSessionOptionsResult
  'agentSession.queuedMessageDelete': AgentSessionMutationResult<AgentSessionQueuedMessageDeleteResult>
  'agentSession.queuedMessageEditHold': AgentSessionQueuedMessageEditHoldResult
  'agentSession.queuedMessageMove': AgentSessionMutationResult<AgentSessionQueuedMessageMoveResult>
  'agentSession.queuedMessageSend': AgentSessionMutationResult<AgentSessionSendResult>
  'agentSession.queuedMessagesResume': AgentSessionMutationResult<AgentSessionQueuedMessagesResumeResult>
  'agentSession.queuedMessagesSendAll': AgentSessionMutationResult<AgentSessionQueuedMessagesSendAllResult>
  'agentSession.queuedMessageUpdate': AgentSessionMutationResult<AgentSessionQueuedMessageUpdateResult>
  'agentSession.readVisual': AgentSessionReadVisualResult
  'agentSession.readVisualImage': AgentSessionReadVisualImageResult
  'agentSession.regenerateName': { accepted: boolean }
  'agentSession.release': { released: true }
  'agentSession.rename': { name: string | null; applied: boolean }
  'agentSession.respondToApproval': AgentSessionMutationResult<AgentSessionPromptResult>
  'agentSession.respondToQuestion': AgentSessionMutationResult<AgentSessionPromptResult>
  /** Without `sessions`, the host could not read what is left. */
  'agentSession.restartContinue': Partial<AgentSessionRestartOffersReply> & {
    continued: AgentSessionRestartContinued[]
    skipped?: string[]
  }
  /** `until: 'taken'` answers `sessions` alone; a run with nothing to report, `continuedSessionIds` alone. */
  'agentSession.restartLaunchSettled': Partial<AgentSessionRestartOffersReply> & {
    continuedSessionIds?: string[]
    continued?: AgentSessionRestartContinued[]
    skipped?: string[]
  }
  'agentSession.restartResumable': AgentSessionRestartOffersReply
  /** Hosts before v1.4.210 answer `dismissed` alone. */
  'agentSession.restartResumableDismiss': Partial<AgentSessionRestartOffersReply> & {
    dismissed: number
  }
  'agentSession.resumeUsageLimitContinue': { ok: true }
  'agentSession.reveal': AgentSessionRevealReply
  'agentSession.rewind': AgentSessionMutationResult<AgentSessionRewindResult>
  'agentSession.rewindCheckpoint': AgentSessionRewindCheckpointAvailability
  'agentSession.send': AgentSessionMutationResult<AgentSessionSendResult>
  'agentSession.sendRecorded': SendRecordedResult
  'agentSession.setOption': AgentSessionMutationResult<AgentSessionOptionResult>
  'agentSession.setTargetSelection': AgentSessionMutationResult<AgentSessionTargetSelectionResult>
  'agentSession.signInEnv': AgentSessionSignInEnv
  'agentSession.skipAsyncQuestions': { ok: true }
  'agentSession.threadGoal': AgentSessionMutationResult<AgentSessionThreadGoalResult>
  'agentSession.workflowAgentTranscript': AgentSessionWorkflowAgentTranscript
  'agentSessionAttachment.read': RuntimeFilePreviewResult
  'agentSessionAttachment.readTextChunk': AttachmentTextChunk
  'agentSessionAttachment.uploadAbort': { aborted: true }
  'agentSessionAttachment.uploadAppend': { receivedBytes: number }
  'agentSessionAttachment.uploadCommit': AgentSessionAttachmentUploadCommitResult
  'agentSessionAttachment.uploadStart': AgentSessionAttachmentUploadStartResult
}
