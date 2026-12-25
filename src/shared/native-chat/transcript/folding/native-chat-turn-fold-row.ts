import { AGENT_SESSION_COMPACTION_SKIPPED_PRESENTATION } from '../../../agent-session/conversation-context/agent-session-compaction'
import { AGENT_SESSION_MODEL_SWITCH_PRESENTATION } from '../../../agent-session/journal/agent-session-model-switch'
import { AGENT_SESSION_HOOK_SENT_BACK_PRESENTATION } from '../../../agent-session/journal/agent-session-hook-outcome'
import { AGENT_SESSION_GOAL_CHECK_PRESENTATION } from '../../../agent-session/thread-goals/agent-session-goal-check-display'
import { NATIVE_CHAT_GOAL_CHECK_SUMMARY } from '../turns/native-chat-thread-goal-rows'
import { AGENT_SESSION_ORCA_STOP_PRESENTATION } from '../../../agent-session/lifecycle/stopping/agent-session-orca-stop'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../agent-session/journal/agent-session-turn-notice'
import { isAgentSessionReplyBoundaryBlock } from '../../../agent-session/journal/agent-session-reply-boundary'
import { NATIVE_CHAT_ADVISOR_PRESENTATION } from '../notices/native-chat-notice'
import {
  deriveNativeChatRowContent,
  nativeChatRowRendersContent
} from '../row-content/native-chat-row-content'
import { isStoppedBeforeStartBlock } from '../pending-sends/native-chat-stopped-before-start'
import { nativeChatRowRendersProse } from './native-chat-trailing-run'
import {
  isGeneratedImageOperation,
  isImageOperation
} from '../images/native-chat-generated-image'
import { hasNativeChatAskCall } from '../../input/questions/native-chat-ask-row'
import {
  isBackgroundTaskBlock,
  isToolCallBlock,
  isSubagentGroupBlock,
  type NativeChatBlock,
  type NativeChatMessage
} from '../../native-chat-types'
import { isNativeChatOrcaCard } from '../../native-chat-orca-card'
import type { NativeChatTurnFoldRow } from './native-chat-turn-fold'

/** Hosts store a failed hook as a red row carrying the hook's frame; the turn itself completed. */
function isFailedHookBlock(block: NativeChatBlock): boolean {
  const frame = block.type === 'text' && block.tone === 'error' ? block.providerFrame : undefined
  return (
    (frame?.provider === 'codex' && frame.kind === 'notification:hook/completed') ||
    (frame?.provider === 'claude' && frame.kind === 'message:system:hook_response')
  )
}

function reportsOnFinishedReply(block: NativeChatBlock): boolean {
  return block.type === 'text' && block.failure?.kind === 'permissionCheckUnavailable'
}

export function deriveTurnFoldRow(
  message: NativeChatMessage,
  turnKey: string | undefined,
  hasReceipt: boolean
): NativeChatTurnFoldRow {
  const content = deriveNativeChatRowContent(message.blocks)
  const facts = {
    goalCheckAnswer: message.goalCheckAnswer === true,
    turnKey,
    role: message.role,
    rendersProse: nativeChatRowRendersProse(message) && !message.blocks.some(isImageOperation),
    draws:
      hasReceipt || isNativeChatOrcaCard(message) || nativeChatRowRendersContent(message.blocks),
    // Use raw roster blocks: empty rosters render no block, making their plain-text twin the sole spawn record.
    // An MCP App is the call's result the person works in, so it stays out too.
    outlivesTurn:
      isNativeChatOrcaCard(message) ||
      message.blocks.some(
        (block) =>
          isSubagentGroupBlock(block) ||
          isBackgroundTaskBlock(block) ||
          isStoppedBeforeStartBlock(block) ||
          (isToolCallBlock(block) && block.mcpApp !== undefined)
      ),
    // A row about Orca's own stop is stored red for clients that predate it; it reports no failure.
    reportsFailure: message.blocks.some(
      (block) =>
        block.type === 'text' &&
        (block.tone === 'error' || block.failure?.kind === 'usageLimitReached') &&
        block.presentation !== AGENT_SESSION_ORCA_STOP_PRESENTATION &&
        !reportsOnFinishedReply(block) &&
        !isFailedHookBlock(block)
    ),
    explainsTurn:
      message.blocks.some(
        (block) =>
          block.type === 'text' &&
          (block.presentation === 'plan-document' ||
            block.presentation === 'compaction' ||
            block.presentation === AGENT_SESSION_COMPACTION_SKIPPED_PRESENTATION ||
            block.presentation === AGENT_SESSION_ORCA_STOP_PRESENTATION ||
            block.presentation === AGENT_SESSION_TURN_NOTICE_PRESENTATION ||
            block.presentation === AGENT_SESSION_MODEL_SWITCH_PRESENTATION ||
            block.presentation === AGENT_SESSION_HOOK_SENT_BACK_PRESENTATION ||
            block.presentation === AGENT_SESSION_GOAL_CHECK_PRESENTATION ||
            block.presentation === NATIVE_CHAT_GOAL_CHECK_SUMMARY ||
            reportsOnFinishedReply(block))
      ) ||
      (message.blocks.some(isGeneratedImageOperation) &&
        message.blocks.some((block) => block.type === 'image-ref')),
    replyBoundary: message.blocks.some(isAgentSessionReplyBoundaryBlock),
    // Another agent's message and an orphaned tool result are work inside the turn, not a person's boundary.
    endsAnswer:
      (message.role === 'user' && message.from === undefined && content.tools.length === 0) ||
      message.blocks.some(
        (block) =>
          isAgentSessionReplyBoundaryBlock(block) ||
          (block.type === 'text' &&
            (block.presentation === AGENT_SESSION_HOOK_SENT_BACK_PRESENTATION ||
              block.presentation === AGENT_SESSION_GOAL_CHECK_PRESENTATION))
      ),
    endsWordsReply: message.blocks.some(
      (block) => block.type === 'text' && block.presentation === NATIVE_CHAT_ADVISOR_PRESENTATION
    ),
    failedHook: message.blocks.some(isFailedHookBlock),
    asks: hasNativeChatAskCall(message.blocks)
  }
  const speaks =
    message.role === 'assistant' &&
    facts.rendersProse &&
    content.hasText &&
    !facts.outlivesTurn &&
    !facts.explainsTurn
  return { ...facts, replyEnd: speaks ? (content.tools.length > 0 ? 'work' : 'words') : undefined }
}
