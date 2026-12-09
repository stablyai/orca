// A bot's own say over when its chats close and when their agents stop, on top of Orca's defaults.
export type BotChatAutoClose = 'on-item-done' | 'off'

export const BOT_CHAT_AUTO_CLOSE_CHOICES: readonly BotChatAutoClose[] = ['on-item-done', 'off']

/** Longest idle window a bot may name: a week, in minutes. */
export const BOT_CHAT_IDLE_STOP_MAX_MINUTES = 7 * 24 * 60

/** Whether a finished chat closes by itself; on unless the bot turned it off. */
export function botChatAutoClose(bot: { chatAutoClose?: BotChatAutoClose }): BotChatAutoClose {
  return bot.chatAutoClose ?? 'on-item-done'
}

/** The bot's own idle window in milliseconds, null for never, undefined to follow the global one. */
export function botChatIdleStopMs(bot: {
  chatIdleStopMinutes?: number
}): number | null | undefined {
  const minutes = bot.chatIdleStopMinutes
  if (minutes === undefined) {
    return undefined
  }
  return minutes === 0 ? null : minutes * 60_000
}

/** `--idle-shutdown`: whole minutes, `off` (0, never stop) or `default` (null, follow the global one). */
export function parseChatIdleShutdown(value: string): number | null {
  const text = value.trim().toLowerCase()
  if (text === 'off') {
    return 0
  }
  if (text === 'default') {
    return null
  }
  if (/^\d+$/.test(text)) {
    const minutes = Number(text)
    if (minutes >= 1 && minutes <= BOT_CHAT_IDLE_STOP_MAX_MINUTES) {
      return minutes
    }
  }
  throw new Error(
    `--idle-shutdown takes minutes (1 to ${BOT_CHAT_IDLE_STOP_MAX_MINUTES}), off or default.`
  )
}
