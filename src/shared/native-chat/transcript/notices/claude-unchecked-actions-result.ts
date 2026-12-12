import { agentSessionFailureFact } from '../../../agent-session/failures/agent-session-failure'
import {
  agentSessionFailureWords,
  type AgentSessionFailureRowWords
} from '../../../agent-session/failures/agent-session-failure-words'
import type { NativeChatTextBlock } from '../../native-chat-types'

export const CLAUDE_SUCCESS_RESULT_FRAME_KIND = 'message:result:success'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Claude fails a finished reply when auto mode could not check some of its calls: `result` keeps
 *  the reply, `errors` says why, and `permission_denials` marks the calls with `auto_mode_unchecked`. */
export function isClaudeUncheckedActionsResult(value: unknown): boolean {
  return (
    isRecord(value) &&
    value.subtype === 'success' &&
    value.is_error === true &&
    Array.isArray(value.errors) &&
    value.errors.length > 0 &&
    Array.isArray(value.permission_denials) &&
    value.permission_denials.some(
      (denial: unknown) => isRecord(denial) && typeof denial.auto_mode_unchecked === 'string'
    )
  )
}

/** Rows written before Orca read this case carry the reply as their text and the frame beside it. */
export function isClaudeUncheckedActionsFrame(
  frame: NativeChatTextBlock['providerFrame']
): boolean {
  if (
    frame?.provider !== 'claude' ||
    frame.kind !== CLAUDE_SUCCESS_RESULT_FRAME_KIND ||
    frame.payload.truncated
  ) {
    return false
  }
  try {
    return isClaudeUncheckedActionsResult(JSON.parse(frame.payload.head))
  } catch {
    return false
  }
}

/** The short row a reply flagged this way shows in place of repeating the reply. */
export function claudeUncheckedActionsFailureWords(): AgentSessionFailureRowWords {
  return agentSessionFailureWords(agentSessionFailureFact('permissionCheckUnavailable'), {
    agentName: 'Claude',
    surface: 'row'
  })
}
