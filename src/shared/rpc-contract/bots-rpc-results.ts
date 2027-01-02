import type { BotWish, BotWishAsked, BotWishPage } from '../bots/wishes/bot-wish'
import type { AgentJournalRenderItem } from '../agent-session/journal/agent-session-journal-types'
import type {
  AgentSessionCancelResult,
  AgentSessionMutationResult
} from '../agent-session/agent-session-wire'
import type { BotPictureRevision } from '../bot-avatar'
import type { BotRosterClient, BotRosterEntry } from '../bot-roster'
import type { BotToolSignInAttemptView, BotToolSignInProgress } from '../bot-tool-sign-in'
import type {
  BotOwnTool,
  BotToolContext,
  BotToolDetails,
  BotToolProblem,
  BotTools
} from '../bot-tools'
import type { BotChatTreeRead } from '../bots/chat-tree/bot-chat-tree'
import type { BotChatCloseOutcome, BotChatRow } from '../bots/chats/bot-chat-row'
import type { BotChatSearchResult } from '../bots/chats/bot-chat-search'
import type { BotConnectorsView } from '../bots/connectors/bot-connectors-view'
import type { BotItemActivityMark } from '../bots/items/bot-item-activity-marks'
import type { BotItemShown } from '../bots/items/bot-item-question-view'
import type { BotItemsListRead } from '../bots/items/bot-item-schema'
import type { BotItem, BotItemEvent, BotItemStatus } from '../bots/items/bot-items'
import type { BotDeleted, BotDeletePlan } from '../bots/deletion/bot-delete-plan'
import type { BotAskRow } from '../bots/needs-you/bot-ask-row'
import type { BotActivityRead } from '../bots/work/bot-activity-schema'
import type { BotWorkListResult } from '../bots/work/bot-work-list'
import type { BotGroup } from '../bots/groups/bot-group-record-schema'
import type { BotGroupMessage } from '../bots/groups/bot-group-schema'
import type { BotGroupTranscript } from '../bots/groups/bot-group-transcript'
import type { BotImportSource } from '../bots/create/bot-import'
import type { BotNewChatAgent } from '../bots/settings/bot-agent-choices'
import type { BotListWaits } from '../bots/automations/bot-list-waits'
import type { Bot } from '../bots/core/bot-record-schemas'
import type { BotRequestCardReading } from '../bots/requests/bot-request-card'
import type { BotLinkedProjectView } from '../bots/projects/bot-linked-projects'
import type { BotOthersWork } from '../bots/sharing/bot-others-work'
import type { BotShareCandidateSummary, BotSharePartFile } from '../bots/sharing/bot-package'
import type { BotSharePicks } from '../bots/sharing/bot-share-picks'
import type { BotShareReview } from '../bots/sharing/bot-share-received'
import type { BotOwnedShare, BotSharePublished } from '../bots/sharing/bot-share-status'
import type { BotTeamEveryoneView } from '../bots/sharing/bot-team-everyone'
import type { BotRowLineChat } from '../bots/sidebar/bot-row-line'
import type { BotProjectChoices } from '../bots/workspaces/bot-project-choices'
import type { BotOwnSkillsView, BotSkillProjectView } from '../bots/skills/bot-skill-projects'
import type { BotMemoryHistoryView } from '../bots/soul-memory/bot-memory-history'
import type { BotTidyUpView } from '../bots/soul-memory/bot-tidy-up'
import type { ConnectorCloudStatus } from '../bots/connectors/connector-cloud-status'
import type {
  ComposioApp,
  ComposioAppPage,
  ComposioConnections,
  ComposioEventsStatus,
  ComposioKey,
  ComposioKeyState,
  ComposioStatus
} from '../composio/composio-apps'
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
import type { BotOfferSourceState, BotRemoteOfferReceipt } from './bot-remote-offer-params'
import type { BotItemChatOpenTargetResult } from './bots-items-params'
import type { GoogleSetupKeyCandidate } from './google-setup-params'

type BotAgentChoicesAnswer =
  | {
      agents: string[]
      defaultAgent?: string
      newChatAgents?: BotNewChatAgent[]
      unavailable?: Record<string, string>
      /** Answered only to a `proposedName`. */
      offer?: { botsEnabled: boolean; nameTaken: boolean; accountReady: boolean }
    }
  // Read loosely: a teammate sees only `newChatAgents`, and a host of another version may send anything.
  | { agents?: unknown; newChatAgents?: unknown; unavailable?: unknown }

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
  githubReleases?: boolean
  /** Absent until the host's Orca Cloud answered, and from an older host. */
  teams?: boolean
  teamsEvents?: true
  /** The host's name when it is a headless Orca server; null with a window; absent from an older host. */
  signInServer?: string | null
  // Read loosely: a paired host of another version may send anything.
  workIntro?: unknown
}

type BotItemWriteAnswer = {
  item: BotItem
  eventId: string | null
  created?: boolean
  unchanged?: boolean
  /** Set only when the item isn't the writer's own; absent from older hosts. */
  otherBotOwner?: BotItem['owner']
  advice?: { codes: string[]; tip: string }
  slackQuestion?: string
  /** Absent from older hosts. */
  waits?: string
  intro?: string
}

type BotItemEventsPage = { events: BotItemEvent[]; nextCursor?: string; earlierCursor?: string }

type BotItemOwnerShown =
  | (BotItemEventsPage & { item: BotItem; workersTimedOut?: true })
  /** Asked with `eventsOnly`. */
  | (BotItemEventsPage & { item?: undefined; workersTimedOut?: undefined })

type BotGoogleSetupAnswer = {
  run: GoogleSetupRun | null
  blocker?: GoogleSetupBlocker | null
  keyMissing?: boolean
  /** Signed in, but the bot may not use the account yet. Absent from older hosts. */
  awaitsAccess?: boolean
}

export type BotRpcResults = {
  'bots.access.decide': BotSlackResult<undefined>
  'bots.access.list': BotSlackResult<ConnectorAccessRequest[]>
  'bots.access.redeem': BotAccessRedeemOutcome
  'bots.wishes.list': BotWish[]
  'bots.wishes.show': BotWishPage
  'bots.wishes.soulHistory': { rows: BotMemoryHistoryView[] }
  'bots.wishes.decide': Record<string, never>
  'bots.wishes.say': Record<string, never>
  'bots.wishes.ask': BotWishAsked
  'bots.activity': { activity: BotActivityRead }
  'bots.agentChoices': BotAgentChoicesAnswer
  'bots.asks': { bot: string; asks: BotAskRow[] }
  'bots.avatar.read': BotPictureRevision | { png: string | null; avatar?: string | null }
  'bots.avatar.slackIcon.upload': { stored: boolean }
  'bots.avatar.slackIcon.wanted': { wanted: boolean; current: boolean }
  'bots.avatar.upload': { bot: Bot }
  'bots.chat.open': { sessionId: string }
  'bots.chat.reset': { sessionId: string }
  'bots.chatTree': BotChatTreeRead
  'bots.chats': { bot: string; chats: BotChatRow[] }
  'bots.chats.adoptContinuedHome': { adopted: boolean }
  'bots.chats.close': { bot: string; chats: BotChatCloseOutcome[] }
  'bots.chats.open': {
    bot: string
    chatId: string
    title: string | null
    focused: boolean
    opensRoom?: boolean
  }
  'bots.chats.share': { ok: true }
  'bots.chats.own': {
    /** An empty list, not a record, from v1.4.283 to v1.4.290 while bots are off. */
    chats: Record<string, BotRowLineChat[]>
    /** Absent from hosts before v1.4.291. */
    othersWork?: Record<string, BotOthersWork>
  }
  'bots.chats.search': BotChatSearchResult
  'bots.chats.seen': { ok: true }
  'bots.composio.add': { added: boolean }
  'bots.composio.app': ComposioApp
  'bots.composio.apps': ComposioAppPage
  'bots.composio.cancelConnect': { cancelled: string }
  'bots.composio.checkLimit': { limited: boolean }
  'bots.composio.connect': { url: string }
  'bots.composio.connections': ComposioConnections
  'bots.composio.declineKey': { declined: boolean }
  'bots.composio.disconnect': { disconnected: string }
  'bots.composio.events': { message: string }
  'bots.composio.eventsByHand': { hookId: string }
  'bots.composio.eventsStatus': ComposioEventsStatus
  'bots.composio.key': ComposioKey
  'bots.composio.removeKey': { key: ComposioKeyState }
  'bots.composio.setKey': { key: ComposioKeyState }
  'bots.composio.setUpEvents': { done: boolean }
  'bots.composio.setup': { card: string | null; message: string }
  'bots.composio.status': ComposioStatus
  'bots.connection.set': { bot: Bot }
  'bots.connector.offer': { offered: boolean; message: string }
  'bots.connectors': BotConnectorsView
  'bots.create': { bot: Bot }
  'bots.createOffer': { offered: boolean; message: string }
  'bots.definition.export': {
    botId: string
    fileName: string
    filePath: string
    skills: string[]
    memory: string[]
    projectCount: number
  }
  'bots.definition.restore': {
    bot: Bot
    projects: BotLinkedProjectView[]
    restored: { skills: string[]; memory: string[] }
  }
  'bots.delete': BotDeleted
  'bots.deletePlan': BotDeletePlan
  'bots.discord.state': BotSlackResult<ConnectorDiscordState>
  'bots.googleSetup.answer': BotGoogleSetupAnswer
  'bots.googleSetup.importHostKey': BotGoogleSetupAnswer &
    ({ found: true } | { found: false; candidates: GoogleSetupKeyCandidate[] })
  'bots.googleSetup.read': BotGoogleSetupAnswer
  'bots.googleSetup.start': { run: GoogleSetupRun }
  'bots.googleSetup.write':
    | BotGoogleSetupAnswer
    | { routed: 'offer' | 'on' | 'server'; message: string }
  'bots.groups.create': { group: BotGroup }
  'bots.groups.delete': { deleted: boolean }
  'bots.groups.list': { groups: BotGroup[] }
  'bots.groups.newThread': { group: BotGroup; threadId: string }
  'bots.groups.read': BotGroupTranscript
  'bots.groups.renameThread': { group: BotGroup }
  'bots.groups.reorder': { ok: boolean }
  'bots.groups.send': { message: BotGroupMessage }
  'bots.groups.stop': { results: AgentSessionMutationResult<AgentSessionCancelResult>[] }
  'bots.groups.turnRows': { items: AgentJournalRenderItem[] }
  'bots.groups.update': { group: BotGroup }
  'bots.import.done': { message: string }
  'bots.import.plan': { message: string }
  'bots.import.sources': { sources: BotImportSource[] }
  'bots.items.add': BotItemWriteAnswer
  'bots.items.cancel': BotItemWriteAnswer
  'bots.items.chatOpenTarget': BotItemChatOpenTargetResult
  'bots.items.comment': BotItemWriteAnswer
  'bots.items.done': BotItemWriteAnswer
  'bots.items.link': BotItemWriteAnswer | null
  'bots.items.list': {
    botId: string
    botName: string
    items: BotItem[]
    counts: Partial<Record<BotItemStatus, number>>
    nextCursor?: string
  }
  'bots.items.owner.comment': { eventId: string | null }
  'bots.items.owner.list': BotItemsListRead
  'bots.items.owner.mark': {
    marks: Record<string, BotItemActivityMark>
    clearedThrough?: string
    pruneUnverified?: boolean
  }
  'bots.items.owner.opened': { seenEventId: string }
  'bots.items.owner.reassign': BotItemWriteAnswer
  'bots.items.owner.show': BotItemOwnerShown
  'bots.items.owner.snooze': { items: { uid: string; eventId: string | null }[] }
  'bots.items.owner.status': { items: { uid: string; eventId: string | null; woke: boolean }[] }
  'bots.items.reassign': BotItemWriteAnswer
  'bots.items.set': BotItemWriteAnswer
  'bots.items.show': BotItemShown & { nextCursor?: string }
  'bots.kickoff.retry': { retried: boolean }
  'bots.linkedProject.link': { bot: Bot; projects: BotLinkedProjectView[] }
  'bots.linkedProject.unlink': { bot: Bot; projects: BotLinkedProjectView[] }
  'bots.linkedProjects': { botId: string; botName: string; projects: BotLinkedProjectView[] }
  'bots.list': BotsListAnswer
  'bots.lookAround.lookNow': { started: true }
  'bots.lookAround.set': { change: string }
  'bots.memory.edit': { alreadyInMemory?: boolean }
  'bots.memory.forget': { forgot: boolean }
  'bots.memory.history': { rows: BotMemoryHistoryView[] }
  'bots.memory.undo': { undone: boolean }
  'bots.offer.abandon': BotRemoteOfferReceipt
  'bots.offer.answer': { sent: boolean }
  'bots.offer.create': BotRemoteOfferReceipt
  'bots.offer.lookup': BotRemoteOfferReceipt | null
  'bots.offer.reservation': BotOfferSourceState | null
  'bots.offer.reserve': BotOfferSourceState
  'bots.offer.settle': BotOfferSourceState | null
  'bots.request.outcome': BotRequestCardReading
  'bots.projectChoices': BotProjectChoices
  'bots.roster': {
    bots: BotRosterEntry[]
    unreachable?: { name: string }[]
    clients?: BotRosterClient[]
  }
  'bots.sendRunAgain': { sessionId: string }
  'bots.session.start': { sessionId: string; tabGroupId?: string }
  'bots.share.prepare': { candidate: BotShareCandidateSummary; last?: BotSharePicks }
  'bots.share.publish': SkillCloudOperation<BotSharePublished>
  'bots.share.review': { review: BotShareReview | null }
  'bots.share.status': SkillCloudOperation<BotOwnedShare[]>
  'bots.share.stop': SkillCloudOperation<boolean>
  'bots.share.view': { files: BotSharePartFile[] }
  'bots.skillProjects.scan': { projects: BotSkillProjectView[]; own?: BotOwnSkillsView }
  'bots.slack.setUpAppForAccount': BotSlackResult<ConnectorBotSlackViaOrcaResponse>
  'bots.suggest': { suggestion: { id: string; title: string } }
  'bots.suggestions.dismiss': { dismissed: boolean }
  'bots.suggestions.start': { ask: string }
  'bots.takeOver': { sessionId: string }
  'bots.teamShares.add': { bot: Bot }
  'bots.teamShares.everyone': { everyone: BotTeamEveryoneView | null }
  'bots.teamShares.levelsSeen': { bot: Bot }
  'bots.teamShares.remove': { bot: Bot }
  'bots.teamShares.resend': { bot: Bot; emailed: boolean }
  'bots.teamShares.setLevel': { bot: Bot }
  'bots.tidyUp.get': { tidyUp: BotTidyUpView }
  'bots.tidyUp.now': { started: true }
  'bots.tidyUp.undo': { undone: boolean; tidyUp: BotTidyUpView }
  'bots.tools.add': { tool: BotOwnTool }
  'bots.tools.connect':
    /** The tool's agent CLI signs in: the page to open, or null when the CLI opened it. */
    | { authorizationUrl: string | null }
    /** Orca signs in: the host opened the browser itself. */
    | { attemptId: string; authorizationOrigin: string }
  'bots.tools.context': BotToolContext
  'bots.tools.details': BotToolDetails
  'bots.tools.finishSignIn': { finished: string }
  'bots.tools.list': BotTools
  'bots.tools.problems': { problems: Record<string, BotToolProblem> }
  'bots.tools.remove': { removed: string }
  'bots.tools.setHostMcpServers': { hostMcpServers: boolean }
  'bots.tools.signIn.cancel': BotToolSignInAttemptView
  'bots.tools.signIn.finish': BotToolSignInAttemptView
  'bots.tools.signIn.start': BotToolSignInAttemptView
  'bots.tools.signIn.wait': BotToolSignInAttemptView
  'bots.tools.signInStatus': { status: string; progress?: BotToolSignInProgress }
  'bots.tools.update': { tool: BotOwnTool }
  'bots.upNext.seen': { seen: boolean }
  'bots.upNext.unseen': { unseen: Record<string, number> }
  'bots.update': { bot: Bot }
  'bots.work.forget': { forgotten: boolean }
  'bots.work.list': BotWorkListResult
}
