import type { BotMemoryUpdatedNote } from '../../bots/soul-memory/bot-memory-updated-note'
import type { ConnectorOffer } from '../../bots/connectors/bot-connector-offer'
import type { BotSentFiles } from '../../bots/connectors/bot-sent-files'
import type { BotCreateOffer } from '../../bots/create/bot-proposal'
import type { BotImportDone, BotImportPlan } from '../../bots/create/bot-import-cards'
import type { BotRequestCard } from '../../bots/requests/bot-request-card'
import type { GoogleSetupCardRef } from '../../google/google-setup-card'
import type { ComposioSetupCardRef } from '../../composio/composio-setup-card'
import type { AgentJournalToolAddedItem } from '../../agent-journal-orca-card-items'
import type { SentSessionRequest } from '../transcript/events/sent-session-request'

/** Each card a status line can carry in place of its text, by its field. */
export type NativeChatBotCardFieldValues = {
  botMemoryUpdated: BotMemoryUpdatedNote
  /** A bot's Connect card for a connector it needs; read with `connectorOfferOf`. */
  connectorOffer: ConnectorOffer
  /** A bot's plan for bringing over a bot from another app; read with `botImportPlanOf`. */
  botImportPlan: BotImportPlan
  /** What that import brought over; read with `botImportDoneOf`. */
  botImportDone: BotImportDone
  /** A request to a bot, in the chat that sent it; read with `botRequestCardOf`. */
  botRequest: BotRequestCard
  /** Files the bot sent to its chat app mid-turn; read with `botSentFilesOf`. */
  botSentFiles: BotSentFiles
  sentSessionRequest: SentSessionRequest
  /** A Google setup card in a bot's chat; read with `googleSetupCardOf`. */
  googleSetup: GoogleSetupCardRef
  /** A Composio setup card in a bot's chat; read with `composioSetupCardOf`. */
  composioSetup: ComposioSetupCardRef
  /** A bot's proposal for a new bot; read with `botCreateOfferOf`. */
  botCreateOffer: BotCreateOffer
}

/** Clients read these only through `nativeChatBotCardOf`, so a new field needs a kind (and a phone
 *  decision) to show anywhere. */
export type NativeChatBotCardFields = {
  [F in keyof NativeChatBotCardFieldValues]?: NativeChatBotCardFieldValues[F]
}

/** Each card a whole message is drawn as, by its field. */
export type NativeChatBotMessageCardFieldValues = {
  /** Projected fact: this chat's bot gave itself a tool. */
  toolAdded: Omit<AgentJournalToolAddedItem, 'kind'>
}

/** Read only through `nativeChatBotMessageCardOf`, like the status-line cards. */
export type NativeChatBotMessageCardFields = {
  [F in keyof NativeChatBotMessageCardFieldValues]?: NativeChatBotMessageCardFieldValues[F]
}
