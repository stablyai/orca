import type { BotRosterClient, BotRosterEntry } from '../bot-roster'
import type { BotToolSignInAttemptView } from '../bot-tool-sign-in'
import type { BotOwnTool, BotToolProblem, BotTools } from '../bot-tools'
import type { BotChatCloseOutcome, BotChatRow } from '../bots/chats/bot-chat-row'
import type { BotConnectorsView } from '../bots/connectors/bot-connectors-view'
import type { BotItemShown } from '../bots/items/bot-item-question-view'
import type { BotItem, BotItemStatus } from '../bots/items/bot-items'
import type { BotAskRow } from '../bots/needs-you/bot-ask-row'
import type { BotWorkListResult } from '../bots/work/bot-work-list'
import type { BotGroup } from '../bots/groups/bot-group-record-schema'
import type {
  BotGroupCanvas,
  BotGroupMarksPage,
  BotGroupRoomView,
  BotGroupScheduledPost,
  BotGroupSearchHit
} from '../bots/groups/bot-group-room-marks'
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
import type { GoogleSetupBlocker } from '../google/google-setup-blocker'
import type { GoogleSetupRun } from '../google/google-setup-run'
import type { SkillCloudOperation } from '../skills/sharing/skill-cloud-contract'
import type { MayLack } from './older-host-reply'

/** Hosts before v1.4.272 leave out `wait`. */
export type BotItemAnswer = MayLack<BotItem, 'wait'>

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
  botsEnabled?: boolean
  githubEvents2?: boolean
  githubWorkflows?: boolean
  githubCiFinished?: boolean
  /** The host's name when it is a headless Orca server; null with a window; absent from an older host. */
  signInServer?: string | null
  // Read loosely: a paired host of another version may send anything.
  workIntro?: unknown
}

type BotItemWriteAnswer = {
  item: BotItemAnswer
  eventId: string | null
  created?: boolean
  unchanged?: boolean
  advice?: { codes: string[]; tip: string }
  intro?: string
}

type BotGoogleSetupAnswer = {
  run: GoogleSetupRun | null
  blocker?: GoogleSetupBlocker | null
  keyMissing?: boolean
}

export type BotRpcResults = {
  'bots.access.decide': BotSlackResult<undefined>
  'bots.access.list': BotSlackResult<ConnectorAccessRequest[]>
  'bots.access.redeem': BotAccessRedeemOutcome
  'bots.agentChoices': BotAgentChoicesAnswer
  'bots.asks': { bot: string; asks: BotAskRow[] }
  'bots.chat.open': { sessionId: string }
  'bots.chat.reset': { sessionId: string }
  'bots.chats': { bot: string; chats: BotChatRow[] }
  'bots.chats.close': { bot: string; chats: BotChatCloseOutcome[] }
  'bots.chats.open': {
    bot: string
    chatId: string
    title: string | null
    focused: boolean
    opensRoom?: boolean
  }
  'bots.composio.events': { message: string }
  'bots.composio.key': ComposioKey
  'bots.composio.setup': { card: string | null; message: string }
  'bots.connector.offer': { offered: boolean; message: string }
  'bots.connectors': BotConnectorsView
  'bots.create': { bot: Bot }
  'bots.createOffer': { offered: boolean; message: string }
  'bots.discord.state': BotSlackResult<ConnectorDiscordState>
  'bots.googleSetup.read': BotGoogleSetupAnswer
  'bots.googleSetup.write':
    | BotGoogleSetupAnswer
    | { routed: 'offer' | 'on' | 'server'; message: string }
  'bots.groups.canvas': BotGroupCanvas
  'bots.groups.canvasWrite': BotGroupCanvas
  'bots.groups.create': { group: BotGroup }
  'bots.groups.list': { groups: BotGroup[] }
  'bots.groups.marks': BotGroupMarksPage
  'bots.groups.post': { groupId: string; threadId?: string; postId: string; woke: string[] }
  'bots.groups.schedule': { post: BotGroupScheduledPost }
  'bots.groups.scheduled': { posts: BotGroupScheduledPost[] }
  'bots.groups.search': { groupId: string; hits: BotGroupSearchHit[] }
  'bots.groups.view': BotGroupRoomView
  'bots.import.done': { message: string }
  'bots.import.plan': { message: string }
  'bots.import.sources': { sources: BotImportSource[] }
  'bots.items.add': BotItemWriteAnswer
  'bots.items.cancel': BotItemWriteAnswer
  'bots.items.comment': BotItemWriteAnswer
  'bots.items.done': BotItemWriteAnswer
  'bots.items.link': BotItemWriteAnswer | null
  'bots.items.list': {
    botId: string
    botName: string
    items: BotItemAnswer[]
    counts: Partial<Record<BotItemStatus, number>>
    nextCursor?: string
  }
  'bots.items.reassign': BotItemWriteAnswer
  'bots.items.set': BotItemWriteAnswer
  'bots.items.show': Omit<BotItemShown, 'item'> & { item: BotItemAnswer; nextCursor?: string }
  'bots.list': BotsListAnswer
  'bots.lookAround.set': { change: string }
  'bots.memory.forget': { forgot: boolean }
  'bots.request.outcome': BotRequestCardReading
  'bots.roster': {
    bots: BotRosterEntry[]
    unreachable?: { name: string }[]
    clients?: BotRosterClient[]
  }
  'bots.session.start': { sessionId: string }
  'bots.share.review': { review: BotShareReview | null }
  'bots.share.status': SkillCloudOperation<BotOwnedShare[]>
  'bots.share.stop': SkillCloudOperation<boolean>
  'bots.slack.setUpAppForAccount': BotSlackResult<ConnectorBotSlackViaOrcaResponse>
  'bots.suggest': { suggestion: { id: string; title: string } }
  'bots.tools.add': { tool: BotOwnTool }
  'bots.tools.connect':
    | { authorizationUrl: string | null }
    | { attemptId: string; authorizationOrigin: string; authorizationUrl?: undefined }
  'bots.tools.finishSignIn': { finished: string }
  'bots.tools.list': BotTools
  'bots.tools.problems': { problems: Record<string, BotToolProblem> }
  'bots.tools.remove': { removed: string }
  'bots.tools.signIn.start': BotToolSignInAttemptView
  'bots.update': { bot: Bot }
  'bots.work.forget': { forgotten: boolean }
  'bots.work.list': BotWorkListResult
}
