import type {
  CatalogAgentInteractionDetection,
  CatalogCommandDelivery
} from '../../../agent-session/options/catalog-providers/agent-session-option-catalog-types'

/** A held pick waited for a queued message that started a new turn; it waits for that turn instead. */
export class NativeChatHeldPickDeferredError extends Error {
  constructor() {
    super('A queued message started a turn before the held pick was typed.')
    this.name = 'NativeChatHeldPickDeferredError'
  }
}

export type ClaudeModelSwitchOutcome = 'applied' | 'rejected' | 'unknown'

export type NativeChatSessionOptionDispatchResult = {
  outcome?: ClaudeModelSwitchOutcome
}

export type NativeChatSessionOptionDispatchCommand = (
  command: string,
  options?: {
    detectAgentInteraction?: CatalogAgentInteractionDetection
    expectedChoiceLabel?: string
    delivery?: CatalogCommandDelivery
    /** Let queued chat sends go first instead of cancelling them. */
    afterQueuedSends?: boolean
    /** Refuse the command rather than clear text the user has not sent. */
    keepUnsentText?: boolean
    /** The unsent-text messages name effort; any other option gets the generic refusal. */
    optionId?: string
  }
) =>
  | Promise<NativeChatSessionOptionDispatchResult | void>
  | NativeChatSessionOptionDispatchResult
  | void
