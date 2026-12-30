import type { BotAgent } from '../bot-types'

/** Where a connector conversation comes from. */
export const CONNECTOR_SOURCES = [
  'slack',
  'github',
  'linear',
  'discord',
  'teams',
  'telegram',
  'lark',
  'imessage',
  // Every chat app that a plugin connects; which one, says `appName` or the id.
  'plugin'
] as const
export type ConnectorSource = (typeof CONNECTOR_SOURCES)[number]

/** Chat apps that this computer talks to itself, without the cloud. */
const LOCAL_CHAT_APP_SOURCES = ['lark', 'telegram', 'imessage', 'plugin'] as const
export type LocalChatAppSource = (typeof LOCAL_CHAT_APP_SOURCES)[number]

export const isLocalChatAppSource = <Source extends string>(
  source: Source
): source is Source & LocalChatAppSource => LOCAL_CHAT_APP_SOURCES.some((each) => each === source)

/** Those of them with groups: threads to leave and mute, and questions answered in words. */
export const LOCAL_GROUP_CHAT_SOURCES = ['lark', 'telegram', 'plugin'] as const
export type LocalGroupChatSource = (typeof LOCAL_GROUP_CHAT_SOURCES)[number]

export const isLocalGroupChatSource = (source: string): source is LocalGroupChatSource =>
  LOCAL_GROUP_CHAT_SOURCES.some((each) => each === source)

/** How agent-facing text names where a conversation comes from. */
export const CONNECTOR_SOURCE_NAMES: Record<ConnectorSource, string> = {
  slack: 'Slack',
  github: 'GitHub',
  linear: 'Linear',
  discord: 'Discord',
  teams: 'Microsoft Teams',
  telegram: 'Telegram',
  lark: 'Feishu / Lark',
  imessage: 'iMessage',
  plugin: 'Chat app'
}

/** What people call the app; a plugin's own name comes with what it brought. */
export function connectorSourceName(of: { source: ConnectorSource; appName?: string }): string {
  return of.appName ?? CONNECTOR_SOURCE_NAMES[of.source]
}

/** Where a conversation's replies land, as a bot reads it: "the Slack thread in #orca", "ENG-42 on Linear". */
export function conversationPlaceText(link: {
  source: ConnectorSource
  appName?: string
  place?: string
}): string {
  const source = connectorSourceName(link)
  if (!link.place) {
    return `the ${source} conversation that woke you`
  }
  return link.source === 'slack' ||
    link.source === 'discord' ||
    link.source === 'teams' ||
    isLocalGroupChatSource(link.source)
    ? `the ${source} thread in ${link.place}`
    : `${link.place} on ${source}`
}

/** The conversation a chat is bound to, and whether its answer to one piece of mail lands there. */
export type ChatMailPlace = { place: string; answersThere: boolean }

/** A bot's home a conversation runs in: its own chat for a thread (`bot`), or the bot's Chat (`bot-chat`). */
export type ExternalConversationBot = { kind: 'bot' | 'bot-chat'; botId: string }

/** Who began a chat's turn: its conversation, or someone in Orca (typing, other chats' mail, automations). */
export type ExternalConversationTurnSource = 'conversation' | 'orca'

export type ExternalConversationOpener = {
  role: 'owner' | 'member'
  /** Their name in the source, for "Sam's DM"; attacker-controlled, shown as text only. */
  name?: string
  /** A direct message with the bot, as opposed to a channel thread. */
  dm?: true
}

export const SLACK_MIRROR_BLOCKS = ['thread_unavailable', 'not_in_channel'] as const
export type SlackMirrorBlocked = (typeof SLACK_MIRROR_BLOCKS)[number]

export const SLACK_MIRROR_POST_STATES = ['posting', 'posted', 'failed'] as const
/** One Orca-typed message's post to its Slack thread. `error`: why a failed one failed, as the
 *  cloud said (connector-slack-mirror-contract's SLACK_MIRROR_ERRORS) or the desktop's own. */
export type SlackMirrorPost = {
  state: (typeof SLACK_MIRROR_POST_STATES)[number]
  at: number
  error?: string
}

export type SlackMirrorHeld = { event: unknown; waiting: string[] }

/** Validated Slack coordinates (team, channel, and thread ts for non-DM threads). */
export type SlackPlace = { teamId: string; channelId: string; threadTs: string | null }

/** An outside thread's native chat, persisted on the workspace it runs in (system-owned). */
export type ExternalConversationLink = {
  source: ConnectorSource
  /** A plugin's chat app only: its own name. */
  appName?: string
  externalId: string
  /** Slack only, for opaque external ids (e.g. automation-adopted threads): validated coordinates. */
  slackPlace?: SlackPlace
  /** Set once by startup backfill when no retained run existed; cleared when `slackPlace` self-heals. */
  slackPlaceChecked?: true
  /** Teams only, whose external id doesn't say: a channel's thread, which a bot can leave. */
  teamsChannel?: true
  sessionId: string
  /** `!new` was sent: the next message opens a new chat. */
  startsOver?: true
  /** Chats `!new` replaced here, oldest first: what they still owe answers in this conversation. */
  earlierChats?: string[]
  /** `!compact`s whose end the conversation is still to be told: the message each is in the chat, and
   *  the delivery Orca's line answers. Main-process data. */
  compacting?: {
    messageId: string
    sessionId: string
    deliveryId: string
    account: string
    bindingId?: string
  }[]
  agent: BotAgent
  /** The chat's `providerSwitchedAtFence` from the last bot-driven switch; distinguishes manual round-trips. */
  agentSwitchFence?: number
  /** In-flight bot-driven switch waiting for handover commit; distinguishes it from a user-staged pick. Main-process data. */
  pendingAgentSwitch?: { agent: BotAgent; baseFence?: number }
  /** The chat's status row pane key, derived from `sessionId`. */
  paneKey: string
  /** Set for a bot's conversation, so every delivery checks the bot and a DM reaches its current Chat. */
  bot?: ExternalConversationBot
  /** The Orca account whose cloud brought its last message: no other account's cloud hears of it.
   *  Absent for a local app's, and until a cloud first watches on links an older Orca wrote. */
  account?: string
  /** The row title, from the message that started it; absent on links an older Orca wrote. */
  title?: string
  /** Where it is, as people name it ("#orca", "orca#3412", "ENG-42"); absent until named and from older hosts. */
  place?: string
  /** Whether its chat's latest turn was its conversation's, as the conversation was told; absent until one starts. */
  lastTurn?: ExternalConversationTurnSource
  /** The opening message of the running turn the conversation adopted to show its prompt, though it
   *  didn't ask for that turn; kept so a restarted watch still tells only its state, never its words.
   *  Cleared at that turn's end. */
  adoptedTurn?: { itemId: string; at: number }
  /** Who began the conversation, as its first delivery said; absent on links an older Orca wrote. */
  opener?: ExternalConversationOpener
  /** Slack only: whether the owner's Orca-typed messages, and the bot's replies to them, post to the
   *  thread too. Absent is off, as on chats from before it. */
  mirror?: boolean
  /** Why the thread takes no more posts, from Slack's answer to the last one. */
  mirrorBlocked?: SlackMirrorBlocked
  /** The owner's messages posted to the thread (or trying), by journal item id; newest kept. */
  mirrorPosts?: Record<string, SlackMirrorPost>
  /** The owner set the switch, so no default (Slack Connect included) changes it again. */
  mirrorChosen?: true
  /** People outside the workspace are in the channel (Slack Connect), as the cloud last said. */
  mirrorExternal?: boolean
  /** Turn ends whose reply waits for the owner's posts (by item id) to post or be dismissed; kept
   *  so a restart still posts them. Main-process data: clients ignore it. */
  mirrorHeld?: SlackMirrorHeld[]
  /** When the owner first opened a bot thread's chat; null until then. Absent on links an older Orca
   *  wrote and on non-bot links, which count as seen. */
  seenAt?: number | null
  /** Slack bot threads: the bot left the thread when someone asked, so replies that don't mention
   *  it never reach it. Main-process data: clients ignore it. */
  muted?: true
  /** The turn (as its conversation numbers it) whose "Left this thread" line Orca still owes
   *  the thread, saved with the mute so a restart still posts it. Main-process data. */
  leaveLine?: number
  createdAt: number
}
