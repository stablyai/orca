import type { AgentJournalProducerLinkage } from '../agent-session/journal/agent-session-journal-types'

/** A transcript message's producer linkage and its client-side delivery facts (never persisted). */
export type NativeChatMessageBase = AgentJournalProducerLinkage & {
  /** Client-only terminal echo placement relative to the current streaming reply. */
  pendingSend?: 'active' | 'queued'
  /** Client-derived submission facts; never persisted and independent of transcript placement. */
  deliveryState?: 'pending' | 'unknown'
  /** Sent into a running turn whose agent has yet to read it. */
  unreadSteer?: true
  /** Client-only saved copy of a send whose delivery is unconfirmed. */
  retainedSendId?: string
}
