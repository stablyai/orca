import type { SelectionOperation } from './structured-agent-session-selection-operations'

/** The latest this-chat-only model pick in one chat. It stays until a later plain model pick is
 * accepted: a refused or unanswered switch leaves the chat on that model. */
export function createStructuredSessionChatOnlyModel() {
  let identity = 0
  return {
    /** True while value picks in this chat must not adopt their model. */
    active: () => identity > 0,
    issued(operation: SelectionOperation): void {
      if (operation.key === 'model' && operation.adoptsModel === false) {
        identity = operation.identity
      }
    },
    accepted(operation: SelectionOperation): void {
      if (
        operation.key === 'model' &&
        operation.adoptsModel !== false &&
        operation.identity > identity
      ) {
        identity = 0
      }
    },
    /** Ends it, and says whether there was one. */
    take(): boolean {
      const had = identity > 0
      identity = 0
      return had
    }
  }
}
