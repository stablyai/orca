import type { BotChatRow } from './bot-chat-row'

/** The chats with no open turn whose last activity is at least `idleMs` old, longest idle first. */
export function idleBotChats(
  rows: readonly BotChatRow[],
  idleMs: number,
  now: number
): BotChatRow[] {
  return rows
    .filter((row) => row.turnOpen !== true && now - row.lastActivityAt >= idleMs)
    .sort((a, b) => a.lastActivityAt - b.lastActivityAt)
}
