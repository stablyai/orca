import type { BotRequestAsker } from './bots/access/bot-acts-for'
import type { BotAgentSetup } from './bots/settings/bot-agent-setup'

/** 'new': a new conversation in the bot's folder each run; 'chat': continue the bot's Chat, or the
 *  chat the target names. */
export type AutomationBotRunsIn = 'new' | 'chat'
/**
 * A channel goes through the bot's Slack app; a Linear issue through Orca's Linear app. channel and
 * linearIssue keep the id or key (C0123ABCD, ENG-123) older clients read and save back; where the
 * host's Orca Cloud takes refs, ref (slack:T1:C1, linear:<org>:<issueId>) is where it posts, and label
 * what people see. 'thread' answers in the Slack thread, pull request or issue the event happened on.
 * 'owner' posts to the bot's paired owner DM on Feishu/Lark, Telegram or iMessage.
 */
type ResultPlace = { ref?: string; label?: string }
export type AutomationBotResultsTo =
  | 'chat'
  | ({ channel: string } & ResultPlace)
  | ({ linearIssue: string } & ResultPlace)
  | 'owner'
  | 'none'
  | 'thread'

/** The channel, Linear issue, or owner DM a result posts to, by its label where saved as a ref. */
export function botResultsPlace(
  resultsTo: Extract<AutomationBotResultsTo, object> | 'owner'
): string {
  if (resultsTo === 'owner') {
    return 'your DM'
  }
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
  /** A scheduled run may keep its summary in history and skip the finished Chat note. */
  skipNoteOnNoReply?: boolean
  /** Its own agent and launch for runs in a new conversation; absent, the bot's. Kept when the bot
   *  switches agents, since a launch belongs to its agent. Older hosts drop it. */
  agentSetup?: BotAgentSetup
  /** Whose Home Chat its "chat" runs and results use, and whom its runs act for: a teammate's account
   *  id; absent is the owner. Host-set only. Older hosts drop it. */
  home?: string
  /** Whom its runs read and start work for, when a turn for someone who may only ask made it; its posts
   *  and results stay the owner's. Host-set only. Older hosts drop it. */
  isFor?: BotRequestAsker
}

/** The bot can react to words. A page without words always reaches Chat as a note. */
export function takesBotResultNote(
  target: Pick<AutomationBotTarget, 'runsIn' | 'resultsTo' | 'letBotReact'>,
  words?: string
): boolean {
  return (
    target.resultsTo === 'chat' && target.runsIn === 'new' && (!target.letBotReact || words === '')
  )
}
