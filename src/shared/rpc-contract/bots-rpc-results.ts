import type { BotRosterEntry } from '../bot-roster'
import type { BotGroup } from '../bots/groups/bot-group-record-schema'
import type { BotImportSource } from '../bots/create/bot-import'
import type { BotListWaits } from '../bots/automations/bot-list-waits'
import type { Bot } from '../bots/core/bot-record-schemas'
import type { BotRequestCardReading } from '../bots/requests/bot-request-card'
import type { BotShareReview } from '../bots/sharing/bot-share-received'
import type { BotOwnedShare } from '../bots/sharing/bot-share-status'
import type { ConnectorCloudStatus } from '../bots/connectors/connector-cloud-status'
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
import type { HostBotCopyHost } from '../bots/host-bot-copy'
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

export type BotRpcResults = {
  'bots.access.decide': BotSlackResult<undefined>
  'bots.access.list': BotSlackResult<ConnectorAccessRequest[]>
  'bots.access.redeem': BotAccessRedeemOutcome
  'bots.agentChoices': BotAgentChoicesAnswer
  'bots.chat.open': { sessionId: string }
  'bots.composio.key': ComposioKey
  'bots.create': { bot: Bot }
  'bots.discord.state': BotSlackResult<ConnectorDiscordState>
  'bots.groups.list': { groups: BotGroup[] }
  'bots.hostCopies.list': { hosts: HostBotCopyHost[] }
  'bots.hostCopies.revive': { bot: { id: string | null; name: string }; on: string | null }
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
