import type { AgentSessionFailureRowWords } from '../../../agent-session/failures/agent-session-failure-words'
import type { AgentJournalStatusItem } from '../../../agent-session/journal/agent-session-journal-types'

export const CLAUDE_UNCHECKED_REPLY =
  'The build is green; I could not run the deploy script, so run it yourself.'

export const CLAUDE_UNCHECKED_SENTENCE =
  "Claude couldn't check tool permissions. Some actions did not run. You can continue in this chat."

// Claude Code 2.1.337 flags a finished reply this way when auto mode could not check some calls.
export const CLAUDE_UNCHECKED_RESULT = {
  type: 'result',
  subtype: 'success',
  is_error: true,
  terminal_reason: 'completed',
  stop_reason: 'end_turn',
  api_error_status: null,
  result: CLAUDE_UNCHECKED_REPLY,
  errors: [
    'Auto mode could not check some actions Claude tried, so they did not run: Bash (2 calls). To run them, try again or use another permission mode. [auto_mode_unchecked]'
  ],
  permission_denials: [
    { tool_name: 'Bash', tool_use_id: 'tool-1', tool_input: {}, auto_mode_unchecked: 'no_verdict' },
    { tool_name: 'Bash', tool_use_id: 'tool-2', tool_input: {}, auto_mode_unchecked: 'no_verdict' }
  ]
}

/** The red row a host writes for a failed Claude result, with the result frame kept for Details. */
export function claudeResultStatusRow(
  result: Record<string, unknown>,
  shown: { text: string } | AgentSessionFailureRowWords
): AgentJournalStatusItem {
  const head = JSON.stringify(result)
  return {
    kind: 'status',
    tone: 'error',
    ...shown,
    providerFrame: {
      provider: 'claude',
      kind: 'message:result:success',
      payload: { head, byteLength: head.length, digest: 'digest', truncated: false }
    }
  }
}
