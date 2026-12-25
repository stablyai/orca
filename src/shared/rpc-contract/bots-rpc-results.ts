import type { ConnectorConnectRedeem } from '../../../cloud/packages/connector-contract/src/connect-messages'
import type { BotRosterEntry } from '../bot-roster'
import type { BotGroup } from '../bots/bot-group-record-schema'
import type { BotImportSource } from '../bots/bot-import'
import type { BotListWaits } from '../bots/bot-list-waits'
import type { Bot } from '../bots/bot-record-schemas'
import type { BotRequestCardReading } from '../bots/bot-request-card'
import type { BotShareReview } from '../bots/bot-share-received'
import type { BotOwnedShare } from '../bots/bot-share-status'
import type { ConnectorCloudStatus } from '../bots/connector-cloud-status'
import type { ComposioKey } from '../composio/composio-apps'
import type {
  BotAccessRedeemOutcome,
  ConnectorAccessRequest
} from '../connector-bot-access-contract'
import type { ConnectorDiscordState } from '../connector-bot-discord-contract'
import type {
  BotSlackResult,
  ConnectorBotSlackViaOrcaResponse
} from '../connector-bot-slack-contract'
import type { SkillCloudOperation } from '../skills/sharing/skill-cloud-contract'

// Read loosely: a paired host of another version may send anything.
type BotAgentChoicesAnswer = {
  agents?: unknown
  newChatAgents?: unknown
  unavailable?: unknown
}

export type BotsListAnswer = {
  bots: Bot[]
  threadReplies?: boolean
  webhooks?: boolean
  waits?: BotListWaits
  // Read loosely: a paired host of another version may send anything.
  pairedServerAskBotIds?: unknown
  needsYou?: Record<string, number>
  needsYouAt?: number
  needsYouStaleInMs?: number
  // Read loosely: a paired host of another version may send anything.
  needsYouOthersLast?: unknown
  connectorNeedsSignIn?: boolean
  connectorStatus?: ConnectorCloudStatus
}

/** A trip's end: the linked account, or null when it ends at "Open Orca" and its deep link redeems. */
export type ConnectorTripResult = BotSlackResult<ConnectorConnectRedeem | null>
export type ConnectorTripWait =
  | { state: 'waiting' }
  | { state: 'done'; result: ConnectorTripResult }

export type BotRpcResults = {
  'bots.access.decide': BotSlackResult<undefined>
  'bots.access.list': BotSlackResult<ConnectorAccessRequest[]>
  'bots.access.redeem': BotAccessRedeemOutcome
  'bots.agentChoices': BotAgentChoicesAnswer
  'bots.chat.open': { sessionId: string }
  'bots.composio.key': ComposioKey
  'bots.connect.wait': ConnectorTripWait
  'bots.create': { bot: Bot }
  'bots.discord.state': BotSlackResult<ConnectorDiscordState>
  'bots.groups.list': { groups: BotGroup[] }
  'bots.import.sources': { sources: BotImportSource[] }
  'bots.list': BotsListAnswer
  'bots.request.outcome': BotRequestCardReading
  'bots.roster': { bots: BotRosterEntry[] }
  'bots.session.start': { sessionId: string }
  'bots.share.review': { review: BotShareReview | null }
  'bots.share.status': SkillCloudOperation<BotOwnedShare[]>
  'bots.share.stop': SkillCloudOperation<boolean>
  'bots.slack.setUpAppForAccount': BotSlackResult<ConnectorBotSlackViaOrcaResponse>
}
