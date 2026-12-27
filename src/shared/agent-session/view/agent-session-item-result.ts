import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'

/** The reply to `agentSession.item`. */
export type AgentSessionItemResult = {
  item: AgentJournalRenderItem | null
  /** On a not-signed-in failure, for the host's own window only: the saved account its turn ran on. */
  launchedAccountId?: string
  /** Beside it: the account the chat is pinned to now, which its next message uses whatever the host
   *  selects. */
  pinnedAccountId?: string
}
