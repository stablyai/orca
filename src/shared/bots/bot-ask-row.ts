/** One of a chat's asks: `pending`, `answered-delivered`, `answered` (delivery unknown),
 *  `answered-not-delivered` or `cancelled:<cause>`. */
export type JournalBotAsk = { question: string; state: string; at: number }

/** One of a bot's own asks, as `orca bot asks` lists it; `chatId` is the chat's Orca session id. */
export type BotAskRow = JournalBotAsk & { chatId: string }
