import type { AgentType } from '../../agent-status/contracts/agent-status-types'
import type { NativeChatMessage } from '../../native-chat/native-chat-types'
import type {
  OrchestrationWorkerReadFallbackReason,
  OrchestrationWorkerReadResult
} from '../../orchestration/workers/orchestration-worker-output'

export const BOT_WORKER_ARCHIVE_READ_METHOD = 'bots.workerArchiveRead' as const

export type BotWorkerArchiveUnavailableReason =
  | 'not_found_or_expired'
  | 'chat_deleted'
  | 'never_started'
  | 'no_archive'
  | 'transcript_deleted'
  | 'transcript_unreadable'
  | 'no_transcript_captured'
  | 'chat_history_unavailable'
  | 'still_active'
  | 'identity_changed'
  | 'source_changed'
  | 'host_mismatch'
  | 'host_unsupported'
  | 'forbidden'
  | 'unavailable'

export type BotWorkerArchiveAttempt = {
  dispatchId: string
  taskId: string
  title: string
  branch: string | null
  worktreeId: string | null
  workerState: string
  startedAt: number | null
  settledAt: number | null
  provider: AgentType | null
}

export type BotWorkerArchiveCompleteness = 'complete' | 'partial' | 'clipped'

export type BotWorkerArchiveReadResult =
  | {
      status: 'transcript'
      attempt: BotWorkerArchiveAttempt
      completeness: BotWorkerArchiveCompleteness
      messages: NativeChatMessage[]
      cursor: string | null
      hasMore: boolean
      clipping: string[]
      warnings: string[]
      fallbackReason: null
    }
  | {
      status: 'terminal-only'
      attempt: BotWorkerArchiveAttempt
      completeness: 'partial' | 'clipped'
      lines: string[]
      draft: string | null
      truncated: boolean
      cursor: string | null
      hasMore: boolean
      clipping: string[]
      warnings: string[]
      fallbackReason: OrchestrationWorkerReadFallbackReason | null
    }
  | {
      status: 'unavailable'
      reason: BotWorkerArchiveUnavailableReason
      dispatchId: string
      attempt: BotWorkerArchiveAttempt | null
      message: string
    }

const CONTENT_CLIPPING_CODES = new Set([
  'transcript_payload',
  'wire_size',
  'terminal_buffer',
  'block_limit',
  'tool_input_limit'
])

function hasClippingWarning(warnings: readonly string[]): boolean {
  return warnings.some((warning) => /clipped|omitted from oversized|wire-size limit/i.test(warning))
}

function hasPartialWarning(warnings: readonly string[]): boolean {
  return warnings.some((warning) => /older .* omitted|bounded archive/i.test(warning))
}

/**
 * Classifies an archived `worker-read` transcript/terminal page without masking
 * forward-only pagination or payload clipping as a complete transcript.
 */
export function mapWorkerReadToBotArchiveResult(
  attempt: BotWorkerArchiveAttempt,
  result: OrchestrationWorkerReadResult,
  options?: { fromCursor?: boolean }
): BotWorkerArchiveReadResult {
  const clipping = [...new Set(result.clipping ?? [])]
  const warnings = [...new Set(result.warnings ?? [])]
  const attemptWithProvider: BotWorkerArchiveAttempt =
    result.source === 'transcript' ? { ...attempt, provider: result.provider } : attempt

  if (result.source === 'terminal') {
    const isClipped =
      result.terminal.truncated ||
      clipping.some((code) => code !== 'terminal_fallback') ||
      hasClippingWarning(warnings)
    return {
      status: 'terminal-only',
      attempt: attemptWithProvider,
      completeness: isClipped ? 'clipped' : 'partial',
      lines: result.terminal.tail,
      draft: result.terminal.draft ?? null,
      truncated: result.terminal.truncated,
      cursor: result.cursor,
      hasMore: result.cursor !== null,
      clipping,
      warnings,
      fallbackReason: result.fallbackReason
    }
  }

  const isClipped =
    clipping.some((code) => CONTENT_CLIPPING_CODES.has(code)) || hasClippingWarning(warnings)
  const isPartial =
    options?.fromCursor === true ||
    result.transcript.limited ||
    result.contentComplete === false ||
    clipping.includes('message_limit') ||
    hasPartialWarning(warnings)

  return {
    status: 'transcript',
    attempt: attemptWithProvider,
    completeness: isClipped ? 'clipped' : isPartial ? 'partial' : 'complete',
    messages: result.transcript.messages,
    cursor: result.cursor,
    hasMore: result.transcript.hasMore ?? false,
    clipping,
    warnings,
    fallbackReason: null
  }
}

export function unavailableArchiveMessage(reason: BotWorkerArchiveUnavailableReason): string {
  switch (reason) {
    case 'not_found_or_expired':
      return 'This worker record is unavailable or was removed under retention.'
    case 'chat_deleted':
      return 'This worker conversation was deleted.'
    case 'never_started':
      return 'This worker failed before its agent started, so no conversation was recorded.'
    case 'no_archive':
      return 'This worker ended without a preserved conversation or terminal archive.'
    case 'transcript_deleted':
      return 'The saved transcript file for this worker is no longer available.'
    case 'transcript_unreadable':
      return 'The saved transcript file for this worker could not be read.'
    case 'no_transcript_captured':
      return 'No transcript was captured for this worker.'
    case 'chat_history_unavailable':
      return 'This worker chat history is no longer available.'
    case 'still_active':
      return 'This worker is still active and has no archived snapshot yet.'
    case 'identity_changed':
      return 'The worker process changed, so its archived output cannot be verified.'
    case 'source_changed':
      return 'The archived output changed while reading. Reopen the preview to reload it.'
    case 'host_mismatch':
      return 'This worker belongs to a different execution host or the pairing changed.'
    case 'host_unsupported':
      return 'This execution host does not support read-only worker archive previews yet.'
    case 'forbidden':
      return 'You do not have permission to view this worker archive.'
    case 'unavailable':
      return 'This worker archive is not available.'
  }
}

/** Maps orchestration read errors to safe reasons without leaking local paths or raw internals. */
export function classifyBotWorkerArchiveError(
  code: string | undefined,
  rawMessage: string
): BotWorkerArchiveUnavailableReason {
  switch (code) {
    case 'forbidden':
      return 'forbidden'
    case 'worker_never_started':
      return 'never_started'
    case 'dispatch_not_found':
      return 'not_found_or_expired'
    case 'peer_changed':
      return 'host_mismatch'
    case 'worker_identity_changed':
      return 'identity_changed'
    case 'source_changed':
      return 'source_changed'
    case 'transcript_required':
      return 'no_transcript_captured'
    case undefined:
      return 'unavailable'
    case 'archive_unavailable': {
      const lower = rawMessage.toLowerCase()
      if (lower.includes('still active and has no preserved output archive')) {
        return 'still_active'
      }
      if (lower.includes('released without a preserved output archive')) {
        return 'no_archive'
      }
      if (lower.includes('does not support read-only archive previews')) {
        return 'host_unsupported'
      }
      if (lower.includes('no transcript to read')) {
        return 'no_transcript_captured'
      }
      if (lower.includes('transcript_unreadable')) {
        return 'transcript_unreadable'
      }
      if (lower.includes('its transcript is gone')) {
        return 'transcript_deleted'
      }
      if (lower.includes('its chat is no longer recorded')) {
        return 'chat_deleted'
      }
      if (lower.includes('its chat history could not be read')) {
        return 'chat_history_unavailable'
      }
      return 'unavailable'
    }
    default:
      return 'unavailable'
  }
}
