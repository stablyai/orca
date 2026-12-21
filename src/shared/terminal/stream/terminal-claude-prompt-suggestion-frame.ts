/**
 * One frame of `terminal.subscribeClaudePromptSuggestion`: Claude's suggestion in the pane, or null.
 * `error` is the RPC layer's own end for a stream that was refused or failed.
 */
export type TerminalClaudePromptSuggestionFrame =
  | { type: 'suggestion'; text: string | null }
  | { type: 'end' }
  | { type: 'error' }

const MAX_SUGGESTION_LENGTH = 1000

/** A frame as the client reads it off the wire; anything else is dropped. */
export function readTerminalClaudePromptSuggestionFrame(
  raw: unknown
): TerminalClaudePromptSuggestionFrame | null {
  if (!raw || typeof raw !== 'object' || !('type' in raw)) {
    return null
  }
  if (raw.type === 'end' || raw.type === 'error') {
    return { type: raw.type }
  }
  if (raw.type !== 'suggestion' || !('text' in raw)) {
    return null
  }
  const { text } = raw
  return text === null || (typeof text === 'string' && text.length <= MAX_SUGGESTION_LENGTH)
    ? { type: 'suggestion', text }
    : null
}
