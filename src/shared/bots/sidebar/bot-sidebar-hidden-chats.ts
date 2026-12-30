// Per-bot sidebar hidden side chats: hides tabless side chats from the Bots sidebar without closing
// or deleting their conversations, and un-hides them when reopened.
import { botChatFoldKey, botChatFoldPrefix, type BotChatTreeChat } from '../chat-tree/bot-chat-tree'

/** Hidden side chat entries kept; the oldest go first past this. */
export const BOT_SIDEBAR_HIDDEN_CHATS_MAX = 500

/** One chat of one bot on one host, matching `botChatFoldKey`. */
export function botSidebarHiddenChatKey(hostId: string, botId: string, chatId: string): string {
  return botChatFoldKey(hostId, botId, chatId)
}

/** Whether a side chat currently has an active unfinished worker that keeps it listed (#80050). */
export function botChatHasActiveWorker(chat: Pick<BotChatTreeChat, 'origin' | 'running'>): boolean {
  return (
    chat.origin === 'side' &&
    chat.running.some(
      (worker) => worker.dispatchId && !worker.idle && worker.state !== 'unreachable'
    )
  )
}

/** Whether a kept tabless side chat offers "Hide from sidebar" in the Bots sidebar menu. */
export function botChatHideFromSidebarState(
  bot: { keepSideChatsInSidebar?: boolean },
  chat: Pick<BotChatTreeChat, 'origin' | 'homeOf' | 'closed' | 'run' | 'tab' | 'running'>
): 'available' | 'blocked-active-worker' | null {
  if (
    bot.keepSideChatsInSidebar !== true ||
    chat.origin !== 'side' ||
    chat.homeOf !== undefined ||
    chat.closed ||
    chat.run !== undefined ||
    chat.tab !== false
  ) {
    return null
  }
  return botChatHasActiveWorker(chat) ? 'blocked-active-worker' : 'available'
}

export function isHiddenBotSidebarChat(
  chat: Pick<BotChatTreeChat, 'chatId' | 'liveSessionId'>,
  hiddenChatIds: ReadonlySet<string> | undefined
): boolean {
  if (!hiddenChatIds || hiddenChatIds.size === 0) {
    return false
  }
  return (
    hiddenChatIds.has(chat.chatId) ||
    (chat.liveSessionId !== undefined && hiddenChatIds.has(chat.liveSessionId))
  )
}

export function normalizeBotSidebarHiddenChats(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return []
  }
  const deduped: string[] = []
  const seen = new Set<string>()
  for (let index = value.length - 1; index >= 0; index -= 1) {
    const entry: unknown = value[index]
    if (typeof entry === 'string' && entry.length > 0 && !seen.has(entry)) {
      seen.add(entry)
      deduped.push(entry)
    }
  }
  deduped.reverse()
  return deduped.slice(-BOT_SIDEBAR_HIDDEN_CHATS_MAX)
}

/** Persisted hidden keys with one key added (newest last, capped) or removed; unchanged returns input. */
export function withBotSidebarChatHidden(
  hidden: readonly string[],
  key: string,
  isHidden: boolean
): readonly string[] {
  const present = hidden.includes(key)
  if (!isHidden) {
    return present ? hidden.filter((existing) => existing !== key) : hidden
  }
  if (present && hidden.at(-1) === key && hidden.length <= BOT_SIDEBAR_HIDDEN_CHATS_MAX) {
    return hidden
  }
  const rest = present ? hidden.filter((existing) => existing !== key) : hidden
  return [...rest, key].slice(-BOT_SIDEBAR_HIDDEN_CHATS_MAX)
}

/** Removes any key in `keysToRemove`; returns the original array reference when nothing changes. */
export function withoutBotSidebarHiddenChats(
  hidden: readonly string[],
  keysToRemove: ReadonlySet<string>
): readonly string[] {
  if (keysToRemove.size === 0 || !hidden.some((key) => keysToRemove.has(key))) {
    return hidden
  }
  return hidden.filter((key) => !keysToRemove.has(key))
}

/** The chat ids hidden from the sidebar for one bot on one host. */
export function hiddenChatIdsForBot(
  hidden: readonly string[],
  hostId: string,
  botId: string
): ReadonlySet<string> {
  const prefix = botChatFoldPrefix(hostId, botId)
  const ids = new Set<string>()
  for (const key of hidden) {
    if (key.startsWith(prefix)) {
      ids.add(key.slice(prefix.length))
    }
  }
  return ids
}

/** Hidden keys for one bot that should be cleared on a fresh chat-tree read: reopened (`tab === true`),
 *  closed, or no longer present in `chats` (e.g. deleted). */
export function staleOrReopenedHiddenChatKeys(
  hidden: readonly string[],
  hostId: string,
  botId: string,
  chats: readonly Pick<BotChatTreeChat, 'chatId' | 'liveSessionId' | 'closed' | 'tab'>[]
): string[] {
  const prefix = botChatFoldPrefix(hostId, botId)
  const botKeys = hidden.filter((key) => key.startsWith(prefix))
  if (botKeys.length === 0) {
    return []
  }
  const openTablessSessionIds = new Set<string>()
  for (const chat of chats) {
    if (!chat.closed && chat.tab === false) {
      openTablessSessionIds.add(chat.chatId)
      if (chat.liveSessionId !== undefined) {
        openTablessSessionIds.add(chat.liveSessionId)
      }
    }
  }
  return botKeys.filter((key) => !openTablessSessionIds.has(key.slice(prefix.length)))
}
