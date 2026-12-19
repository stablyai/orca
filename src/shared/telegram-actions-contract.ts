// What `orca telegram` asks of a bot's own host, and what it answers: no tokens, only refs and labels.
import type { TelegramPollState } from './connector-bot-telegram-contract'

/** The host acts as the bot of the chat it verified sent the call, so the CLI sends its session with each. */
export const BOT_TELEGRAM_ACTION_METHOD_NAMES = [
  'bots.telegram.post',
  'bots.telegram.attach',
  'bots.telegram.react',
  'bots.telegram.edit',
  'bots.telegram.delete',
  'bots.telegram.pin',
  'bots.telegram.check',
  'bots.telegram.find'
] as const

/** A table's cards repeat its headers, so a short text can grow into thousands of messages. */
export const TELEGRAM_POST_MAX_MESSAGES = 20

/** telegram:<telegramBotId>/<chatId>[:topic:<threadId>][:<messageId>], and whom or what it names. */
export type TelegramRefView = { ref: string; label: string }

export type TelegramPostedMessage = TelegramRefView & {
  chatId: number
  messageId: number
  threadId?: number
  /** It was posted, but Orca couldn't save that the bot posted it. */
  note?: string
}

export type TelegramPostResult = TelegramPostedMessage & {
  /** A text too long for one message: the refs of the messages after the first. */
  more?: string[]
  /** Files posted after the words, each its own message. */
  files?: { name: string; ref: string }[]
}

export type TelegramBotCheck = {
  telegramBotId: string
  username: string
  /** Telegram answered this bot's token just now. */
  connected: boolean
  pollState: TelegramPollState
  /** Someone proved they own the bot; until then it messages no one. */
  claimed: boolean
  problem?: string
}

export type TelegramCheckResult = {
  bots: TelegramBotCheck[]
  target?: TelegramRefView
  access?: { reachable: boolean; type?: string; forum?: boolean; problem?: string }
}

export type TelegramMatch = TelegramRefView & {
  kind: 'owner' | 'member' | 'group'
  username?: string
  /** False for a group the bot has seen that its owner hasn't let it post in. */
  allowed: boolean
}

export type TelegramFindResult = { matches: TelegramMatch[]; note?: string }
