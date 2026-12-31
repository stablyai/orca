import type { AgentSessionContinuationRequest } from '../../agent-session/conversation-context/agent-session-continuation'
import { isTuiAgent } from '../../agent-launch/catalog/tui-agent-config'
import type { AiVaultSession, AiVaultSessionPreviewMessage } from '../contracts/ai-vault-types'
import {
  isAiVaultDatabaseSession,
  isHostPreparedAiVaultHandoff
} from '../contracts/ai-vault-session-handoff'
import { aiVaultSessionLogFilePath } from '../session-display/ai-vault-session-log-resource'
import { aiVaultHandOffFolder } from './ai-vault-moved-folder'
import { isCursorAcpSessionRow } from '../session-display/cursor-acp-session-path'

export function canContinueAiVaultSessionInNewSession(
  session: AiVaultSession,
  targetWorktreeId: string | null | undefined
): boolean {
  return Boolean(
    targetWorktreeId &&
    // Only its chat holds the conversation, so the hand-off starts from that chat instead.
    !isCursorAcpSessionRow(session) &&
    // Its host prepares the conversation when Hand Off opens, even with no preview text.
    (isHostPreparedAiVaultHandoff(session) ||
      vaultTranscriptPath(session) ||
      session.previewMessages.some((message) => message.text.trim()))
  )
}

/** The History row fields a hand-off reads; a phone sends the required ones to its host. */
export type AiVaultContinuationSession = Pick<
  AiVaultSession,
  'agent' | 'title' | 'cwd' | 'filePath' | 'lastUserPrompt'
> &
  Partial<Pick<AiVaultSession, 'messageCount' | 'movedTo' | 'previewMessagesUnread'>> & {
    previewMessages: readonly Pick<AiVaultSessionPreviewMessage, 'role' | 'text'>[]
  }

export type AiVaultSessionContinuationTarget = {
  session: AiVaultContinuationSession
  targetWorktreeId: string
  targetWorkspacePath: string
}

export function prepareAiVaultSessionContinuation(
  args: AiVaultSessionContinuationTarget & {
    /** The conversation's file as its host prepared it, for rows that name no readable one. */
    savedTranscriptPath?: string
  }
): AgentSessionContinuationRequest {
  const { session, targetWorktreeId, targetWorkspacePath } = args
  const folder = aiVaultHandOffFolder(session)
  return {
    source: {
      capturedText: previewTranscript(session),
      sourceAgent: isTuiAgent(session.agent) ? session.agent : null,
      sourceTitle: session.title,
      sourceWorkingDirectory: folder.named,
      transcriptPath: args.savedTranscriptPath ?? vaultTranscriptPath(session),
      // Use provider-authenticated prompts; preview user entries may contain tool results or injected skills.
      lastPrompt: session.lastUserPrompt ?? null,
      lastAssistantMessage: latestAssistantPreview(session)
    },
    worktreeId: targetWorktreeId,
    workspacePath: targetWorkspacePath,
    // Preserve recorded cwd even when the original worktree selection is gone.
    initialCwd: folder.start || targetWorkspacePath,
    launchSource: 'sidebar'
  }
}

function latestAssistantPreview(session: AiVaultContinuationSession): string | null {
  return session.previewMessages.findLast((message) => message.role === 'assistant')?.text ?? null
}

function previewTranscript(session: AiVaultContinuationSession): string {
  return session.previewMessages
    .filter((message) => message.text.trim())
    .map((message) => `${message.role}: ${message.text.trim()}`)
    .join('\n\n')
}

function vaultTranscriptPath(session: AiVaultContinuationSession): string | null {
  // Database rows name an account-wide file; handing that over would expose every conversation in it.
  if (isAiVaultDatabaseSession(session) || isCursorAcpSessionRow(session)) {
    return null
  }
  if (isHostPreparedAiVaultHandoff(session)) {
    // Its host prepared nothing (older or failed): with no preview, only the row's own file is left.
    return previewTranscript(session) ? null : session.filePath.trim() || null
  }
  const logPath = aiVaultSessionLogFilePath(session)
  // A log beside its metadata may be missing: read messages prove it, or a search hit's count.
  const hasMessages = session.previewMessagesUnread
    ? (session.messageCount ?? 0) > 0
    : session.previewMessages.length > 0
  return logPath === session.filePath.trim() || hasMessages ? logPath : null
}
