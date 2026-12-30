// Hidden/parked bot chats: idle side chats tucked into a collapsible shelf while staying live,
// auto-resurfacing whenever new activity, workers, mail, automations, or Needs you arrive.
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { BotChatTreeChat } from '../chat-tree/bot-chat-tree'
import type { BotSidebarChatView } from '../sidebar/bot-sidebar-tree'

/** Maximum hidden chat timestamps kept per bot; oldest entries drop first past this. */
export const BOT_HIDDEN_CHATS_MAX = 500

export const BotHiddenChatsSchema = lazyZodSchema(() =>
  z.record(z.string().min(1), z.number().int().nonnegative())
)

/** Clean copy of persisted hidden chats, dropping invalid stamps and capping to newest entries. */
export function normalizeBotHiddenChats(value: unknown): Record<string, number> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  const entries = Object.entries(value).filter(
    (entry): entry is [string, number] =>
      entry[0].length > 0 &&
      typeof entry[1] === 'number' &&
      Number.isFinite(entry[1]) &&
      entry[1] >= 0
  )
  if (entries.length === 0) {
    return undefined
  }
  return Object.fromEntries(entries.slice(-BOT_HIDDEN_CHATS_MAX))
}

/** Persisted hidden chats with one chat hidden at `hiddenAt` or shown (`null`), newest last. */
export function withBotHiddenChat(
  hidden: Readonly<Record<string, number>> | undefined,
  chatId: string,
  hiddenAt: number | null
): Record<string, number> | undefined {
  const entries = Object.entries(hidden ?? {}).filter(([existing]) => existing !== chatId)
  if (hiddenAt !== null && Number.isFinite(hiddenAt) && hiddenAt >= 0) {
    entries.push([chatId, Math.trunc(hiddenAt)])
  }
  return entries.length > 0 ? Object.fromEntries(entries.slice(-BOT_HIDDEN_CHATS_MAX)) : undefined
}

/** Removes any listed chat ids from `hidden`; returns `hidden` unchanged when none matched. */
export function withoutBotHiddenChats(
  hidden: Readonly<Record<string, number>> | undefined,
  chatIds: readonly string[]
): { changed: boolean; next: Record<string, number> | undefined } {
  if (!hidden || chatIds.length === 0) {
    return { changed: false, next: hidden ? { ...hidden } : undefined }
  }
  const drop = new Set(chatIds)
  let changed = false
  const kept: [string, number][] = []
  for (const entry of Object.entries(hidden)) {
    if (drop.has(entry[0])) {
      changed = true
    } else {
      kept.push(entry)
    }
  }
  if (!changed) {
    return { changed: false, next: { ...hidden } }
  }
  return { changed: true, next: kept.length > 0 ? Object.fromEntries(kept) : undefined }
}

/** Whether a chat row offers Hide / Unhide: live Home Chats, closed chats, and terminal-only runs do not. */
export function botChatOffersHide(
  chat: Pick<BotChatTreeChat, 'origin' | 'homeOf' | 'closed' | 'run'>
): boolean {
  return !chat.run && !chat.closed && chat.origin !== 'home' && chat.homeOf === undefined
}

/** Whether a chat hidden at `hiddenAt` has received activity and should automatically resurface. */
export function botChatShouldResurface(
  chat: Pick<
    BotChatTreeChat,
    | 'live'
    | 'runningTotal'
    | 'lastActiveAt'
    | 'turnDone'
    | 'finished'
    | 'closed'
    | 'origin'
    | 'homeOf'
  >,
  hiddenAt: number
): boolean {
  if (chat.closed || chat.origin === 'home' || chat.homeOf !== undefined) {
    return true
  }
  if (chat.live !== 'idle' || chat.runningTotal > 0) {
    return true
  }
  if (chat.lastActiveAt > hiddenAt) {
    return true
  }
  if ((chat.turnDone?.at ?? 0) > hiddenAt) {
    return true
  }
  return chat.finished.some((worker) => (worker.settledAt ?? worker.startedAt) > hiddenAt)
}

export type HiddenBotSidebarChats<T> = {
  visible: BotSidebarChatView<T>[]
  hidden: BotSidebarChatView<T>[]
}

/** Splits sidebar chat views into visible chats and parked hidden chats, preserving order in each. */
export function splitHiddenBotSidebarChats<T>(
  views: readonly BotSidebarChatView<T>[]
): HiddenBotSidebarChats<T> {
  const visible: BotSidebarChatView<T>[] = []
  const hidden: BotSidebarChatView<T>[] = []
  for (const view of views) {
    if (view.chat.hidden) {
      hidden.push(view)
    } else {
      visible.push(view)
    }
  }
  return { visible, hidden }
}
