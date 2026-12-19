// What `orca telegram` asks of a bot's own host, and what it answers: no tokens, only refs and labels.

/** The host acts as the bot of the chat it verified sent the call, so the CLI sends its session with each. */
export const BOT_TELEGRAM_ACTION_METHOD_NAMES = [
  'bots.telegram.post',
  'bots.telegram.find'
] as const

/** telegram:<telegramBotId>/<chatId>[:topic:<threadId>][:<messageId>], and whom it names. */
export type TelegramRefView = { ref: string; label: string }

export type TelegramPostResult = TelegramRefView & {
  chatId: number
  messageId: number
  threadId?: number
}

export type TelegramFindResult = {
  matches: (TelegramRefView & { kind: 'owner' | 'member'; username?: string })[]
}
