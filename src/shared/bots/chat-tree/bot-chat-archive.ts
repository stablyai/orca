// A desktop navigation choice keyed by host, bot and chat, gated by the host's activity watermark.
import { botChatFoldKey, type BotChatTreeChat } from './bot-chat-tree'

export type BotChatArchive = Readonly<Record<string, number>>

function isFinishedBotChat(chat: BotChatTreeChat): boolean {
  return (
    chat.origin !== 'home' &&
    chat.homeOf === undefined &&
    !chat.run &&
    chat.live === 'idle' &&
    chat.runningTotal === 0
  )
}

export function canArchiveBotChat(chat: BotChatTreeChat): boolean {
  return isFinishedBotChat(chat) && !chat.unread && !chat.unseen
}

export const BOT_CHAT_AUTO_ARCHIVE_CHOICES = ['off', '30m', '2h', '24h', '7d'] as const
export type BotChatAutoArchive = (typeof BOT_CHAT_AUTO_ARCHIVE_CHOICES)[number]

const HOUR_MS = 60 * 60 * 1000
const AUTO_ARCHIVE_IDLE_MS: Readonly<Record<BotChatAutoArchive, number>> = {
  off: 0,
  '30m': HOUR_MS / 2,
  '2h': 2 * HOUR_MS,
  '24h': 24 * HOUR_MS,
  '7d': 7 * 24 * HOUR_MS
}

export function isBotChatAutoArchive(value: unknown): value is BotChatAutoArchive {
  const choices: readonly unknown[] = BOT_CHAT_AUTO_ARCHIVE_CHOICES
  return choices.includes(value)
}

/** Anything unknown leaves auto-archive off. */
export function botChatAutoArchiveIdleMs(value: unknown): number {
  return isBotChatAutoArchive(value) ? AUTO_ARCHIVE_IDLE_MS[value] : 0
}

/** What auto-archive weighs beyond the manual archive: the idle window, when a chat was last restored,
 *  and the chats on screen (each split pane's front tab), which never archive under the viewer. */
export type BotChatAutoArchiveView = {
  idleMs: number
  now: number
  restored: BotChatArchive
  onScreenSessionIds: readonly string[]
}

function isAutoArchived(auto: BotChatAutoArchiveView, key: string, chat: BotChatTreeChat): boolean {
  if (auto.idleMs <= 0) {
    return false
  }
  const onScreen = auto.onScreenSessionIds
  if (
    onScreen.includes(chat.chatId) ||
    (chat.liveSessionId !== undefined && onScreen.includes(chat.liveSessionId))
  ) {
    return false
  }
  // A worker settling does not move the chat's lastActiveAt, so its dated finish counts as activity;
  // the host's aggregate covers finishes past the shown page, the shown rows cover older hosts.
  const settled = chat.finished.map((worker) =>
    worker.settledUndated ? 0 : (worker.settledAt ?? 0)
  )
  const since = Math.max(
    chat.lastActiveAt,
    auto.restored[key] ?? 0,
    chat.finishedSettledAt ?? 0,
    ...settled
  )
  return auto.now - since >= auto.idleMs
}

export function isBotChatArchived(
  entries: BotChatArchive,
  hostId: string,
  botId: string,
  chat: BotChatTreeChat,
  auto?: BotChatAutoArchiveView
): boolean {
  if (!isFinishedBotChat(chat)) {
    return false
  }
  const key = botChatFoldKey(hostId, botId, chat.chatId)
  const at = entries[key]
  if (at !== undefined && chat.lastActiveAt <= at && canArchiveBotChat(chat)) {
    return true
  }
  // Unopened automation chats stay unread forever, so auto-archive does not wait for them to be read.
  return auto !== undefined && isAutoArchived(auto, key, chat)
}

/** Records a restore so auto-archive waits a full idle window again; archiving clears it. */
export function withBotChatRestored(
  restored: BotChatArchive,
  hostId: string,
  botId: string,
  chat: BotChatTreeChat,
  at: number | null
): BotChatArchive {
  const key = botChatFoldKey(hostId, botId, chat.chatId)
  if (at === null) {
    if (!(key in restored)) {
      return restored
    }
    const next = { ...restored }
    delete next[key]
    return next
  }
  if (restored[key] === at) {
    return restored
  }
  // A restore older than the longest window can no longer hold a chat back, so it is dropped.
  const oldest = at - AUTO_ARCHIVE_IDLE_MS['7d']
  const next: Record<string, number> = { [key]: at }
  for (const [other, when] of Object.entries(restored)) {
    if (other !== key && when > oldest) {
      next[other] = when
    }
  }
  return next
}

export function withBotChatArchive(
  entries: BotChatArchive,
  hostId: string,
  botId: string,
  chat: BotChatTreeChat,
  archived: boolean
): BotChatArchive {
  const key = botChatFoldKey(hostId, botId, chat.chatId)
  if (archived) {
    if (!canArchiveBotChat(chat) || entries[key] === chat.lastActiveAt) {
      return entries
    }
    return { ...entries, [key]: chat.lastActiveAt }
  }
  if (!(key in entries)) {
    return entries
  }
  const next = { ...entries }
  delete next[key]
  return next
}

export type BotChatArchiveStore = {
  fresh: () => BotChatArchive
  /** False when the value was not saved. */
  write: (next: BotChatArchive) => boolean
}

/** Saves an archive or restore so a failed write leaves the chat in the list it was in. */
export function saveBotChatArchived(
  stores: { archive: BotChatArchiveStore; restored: BotChatArchiveStore },
  hostId: string,
  botId: string,
  chat: BotChatTreeChat,
  archived: boolean,
  now: number
): void {
  const writeArchive = (): boolean => {
    const base = stores.archive.fresh()
    const next = withBotChatArchive(base, hostId, botId, chat, archived)
    return next === base || stores.archive.write(next)
  }
  const writeRestored = (): boolean => {
    const base = stores.restored.fresh()
    const next = withBotChatRestored(base, hostId, botId, chat, archived ? null : now)
    return next === base || stores.restored.write(next)
  }
  // The archive entry goes first on archive and last on restore, so the restore mark is in place
  // before the chat returns to Active; otherwise its old activity would auto-archive it again.
  if (archived) {
    if (writeArchive()) {
      writeRestored()
    }
  } else if (writeRestored()) {
    writeArchive()
  }
}

/** A stored archive, or null when anything in it is malformed. */
export function parseBotChatArchive(value: unknown): BotChatArchive | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    return null
  }
  const entries: Record<string, number> = {}
  for (const [key, watermark] of Object.entries(value)) {
    if (typeof watermark !== 'number' || !Number.isFinite(watermark)) {
      return null
    }
    entries[key] = watermark
  }
  return entries
}

/** Malformed stored data hides nothing. */
export function botChatArchiveOrEmpty(value: unknown): BotChatArchive {
  return parseBotChatArchive(value) ?? {}
}
