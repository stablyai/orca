import type { AgentJournalProducerLinkage } from '../agent-session/journal/agent-session-journal-types'

/** What a person's steer shows under it: unread while the agent has yet to read it, or cut off by
 *  a Stop or a close before it did. */
export type NativeChatSteerMarks = {
  /** Sent into a running turn whose agent has yet to read it. */
  unreadSteer?: true
  /** The message's client id, while the agent holds it for its running step and can take it now. */
  sendNowId?: string
  /** A steer a Stop or a close cut off before the agent read it. */
  notAnswered?: 'stop' | 'close'
}

/** A structured row's journal producer linkage, and its steer marks. */
export type NativeChatJournalRowFields = AgentJournalProducerLinkage & NativeChatSteerMarks
