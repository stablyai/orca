import type { BotAgentSetup } from './bots/bot-agent-setup'

/** 'new': a new conversation in the bot's folder each run; 'chat': continue the bot's Chat, or the
 *  chat the target names. */
export type AutomationBotRunsIn = 'new' | 'chat'
export type LocalOwnerConnector = 'lark' | 'telegram' | 'imessage'
export type OwnerResultsTo = 'owner' | `owner:${LocalOwnerConnector}`

const OWNER_CONNECTOR_ALIASES: Readonly<Record<string, LocalOwnerConnector>> = {
  feishu: 'lark',
  lark: 'lark',
  telegram: 'telegram',
  imessage: 'imessage'
}

const OWNER_CONNECTOR_LABELS: Readonly<Record<LocalOwnerConnector, string>> = {
  lark: 'your Feishu / Lark DM',
  telegram: 'your Telegram DM',
  imessage: 'your iMessage chat'
}

/**
 * A channel goes through the bot's Slack app; a Linear issue through Orca's Linear app. channel and
 * linearIssue keep the id or key (C0123ABCD, ENG-123) older clients read and save back; where the
 * host's Orca Cloud takes refs, ref (slack:T1:C1, linear:<org>:<issueId>) is where it posts, and label
 * what people see. 'thread' answers in the Slack thread, pull request or issue the event happened on.
 * 'owner' (or 'owner:<connector>') posts to the bot's paired owner DM on a desktop connector.
 */
type ResultPlace = { ref?: string; label?: string }
export type AutomationBotResultsTo =
  | 'chat'
  | ({ channel: string } & ResultPlace)
  | ({ linearIssue: string } & ResultPlace)
  | OwnerResultsTo
  | 'none'
  | 'thread'

export function isOwnerResultsTo(
  resultsTo: AutomationBotResultsTo | undefined
): resultsTo is OwnerResultsTo {
  return (
    resultsTo === 'owner' ||
    resultsTo === 'owner:lark' ||
    resultsTo === 'owner:telegram' ||
    resultsTo === 'owner:imessage'
  )
}

export function ownerResultsConnector(resultsTo: OwnerResultsTo): LocalOwnerConnector | undefined {
  switch (resultsTo) {
    case 'owner:lark':
      return 'lark'
    case 'owner:telegram':
      return 'telegram'
    case 'owner:imessage':
      return 'imessage'
    case 'owner':
      return undefined
  }
}

export function ownerResultsLabel(resultsTo: OwnerResultsTo): string {
  const connector = ownerResultsConnector(resultsTo)
  return connector ? OWNER_CONNECTOR_LABELS[connector] : 'your DM'
}

/** Parses `owner` or `owner:<feishu|lark|telegram|imessage>` into its canonical target, else null. */
export function parseOwnerTarget(
  raw: string
): { value: OwnerResultsTo; connector?: LocalOwnerConnector } | null {
  const trimmed = raw.trim().toLowerCase()
  if (trimmed === 'owner') {
    return { value: 'owner' }
  }
  if (!trimmed.startsWith('owner:')) {
    return null
  }
  const connector = OWNER_CONNECTOR_ALIASES[trimmed.slice('owner:'.length)]
  return connector ? { value: `owner:${connector}`, connector } : null
}

/** The channel or Linear issue a result posts to, by its label where the host saved it as a ref. */
export function botResultsPlace(resultsTo: Extract<AutomationBotResultsTo, object>): string {
  return resultsTo.label ?? ('channel' in resultsTo ? resultsTo.channel : resultsTo.linearIssue)
}

/** The bot an automation runs as: its folder, agent and preamble replace the project target. */
export type AutomationBotTarget = {
  botId: string
  runsIn: AutomationBotRunsIn
  /** With runsIn 'chat': the one of the bot's chats runs continue instead of its Home Chat, and its
   *  title when saved. A run whose chat is gone fails rather than going to the Home Chat, unless
   *  homeIfGone: set when Orca chose the chat (a wait runs in the chat that made it), not a person.
   *  toConversation: that wait was made by a turn its chat's thread owns, so its run answers there. */
  chat?: { sessionId: string; title?: string; homeIfGone?: true; toConversation?: true }
  resultsTo: AutomationBotResultsTo
  /** Results to the bot's Chat start a turn, as a message the bot answers; off, they wait there as a
   *  note it reads with the person's next message. Older hosts drop it and always start one. */
  letBotReact?: boolean
  /** Its own agent and launch for runs in a new conversation; absent, the bot's. Kept when the bot
   *  switches agents, since a launch belongs to its agent. Older hosts drop it. */
  agentSetup?: BotAgentSetup
  /** Whose Home Chat its "chat" runs and results use, and whom its runs act for: a teammate's account
   *  id; absent is the owner. Host-set only. Older hosts drop it. */
  home?: string
}
