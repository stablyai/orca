// The card a bot shows with `orca bot agent set`: confirms changing the bot's default agent for new chats.
import * as z from 'zod'
import { tuiAgentDisplayName } from '../agent-launch/catalog/tui-agent-display-names'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../agent-session/journal/agent-session-turn-notice'
import type {
  AgentJournalBoundedPayload,
  AgentJournalPlainStatusItem
} from '../agent-session/journal/agent-session-journal-types'
import { BotAgentSchema } from './core/bot-agents'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const BOT_AGENT_SET_OFFER_FRAME_KIND = 'bot-agent-set-offer:v1'

export const BotAgentSetOfferSchema = lazyZodSchema(() =>
  z.object({
    botId: z.string().min(1),
    botName: z.string().min(1),
    offerId: z.string().min(1),
    agent: BotAgentSchema,
    model: z.string().min(1).optional(),
    effort: z.string().min(1).optional(),
    previousAgent: BotAgentSchema,
    previousModel: z.string().min(1).optional(),
    previousEffort: z.string().min(1).optional(),
    offeredAt: z.number()
  })
)

export type BotAgentSetOfferRecord = z.infer<typeof BotAgentSetOfferSchema>

/** Formats optional model + effort suffix for offer copy (` (model@effort)`, ` (model)`, or ` (@effort)`). */
export function formatBotAgentOfferSpec(model?: string, effort?: string): string {
  if (model && effort) {
    return ` (${model}@${effort})`
  }
  if (model) {
    return ` (${model})`
  }
  if (effort) {
    return ` (@${effort})`
  }
  return ''
}

/** Fallback line shown when a client does not render the interactive offer card. */
export function botAgentSetOfferText(offer: BotAgentSetOfferRecord): string {
  const nextLabel = tuiAgentDisplayName(offer.agent) ?? offer.agent
  const specPart = formatBotAgentOfferSpec(offer.model, offer.effort)
  return `${offer.botName} proposes changing its default agent for new chats to ${nextLabel}${specPart}. Confirm in Bot Settings or Orca.`
}

/** Journal item carrying the offer inside a providerFrame so older clients fall back to `text`. */
export function botAgentSetOfferBody(
  offer: BotAgentSetOfferRecord,
  payload: AgentJournalBoundedPayload
): AgentJournalPlainStatusItem {
  return {
    kind: 'status',
    text: botAgentSetOfferText(offer),
    presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
    providerFrame: {
      provider: 'orca',
      kind: BOT_AGENT_SET_OFFER_FRAME_KIND,
      payload
    }
  }
}
