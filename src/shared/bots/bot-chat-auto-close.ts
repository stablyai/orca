// A bot side chat whose items are all done or canceled closes itself after a short countdown, unless
// something in it is still going, the owner is in it or hasn't seen its last reply, or kept it open.
export const BOT_CHAT_AUTO_CLOSE_MS = 2 * 60_000

/** A desktop renews its hold well inside this; a closed window's hold lapses on its own. */
export const BOT_CHAT_AUTO_CLOSE_HOLD_LEASE_MS = 30_000

/** What a chat's strip and row show: counting down to `closesAt`, paused while someone is in it or
 *  has an unsent message, or kept open until new work finishes. */
export type BotChatAutoCloseView =
  | { phase: 'counting'; closesAt: number }
  | { phase: 'held' }
  | { phase: 'kept' }

/** Longest holder id a client may send; each chat keeps at most this many holders. */
export const BOT_CHAT_AUTO_CLOSE_HOLDER_MAX_LENGTH = 128
export const BOT_CHAT_AUTO_CLOSE_HOLDERS_MAX = 16

/** What one chat's items say: how many, how many still open, the latest close, and the sum of every
 *  close time (so a different set closed in the same millisecond still reads as different). */
export type BotChatItemFacts = {
  total: number
  open: number
  lastClosedAt: number | null
  closeSum: number
}

/** Whether the owner has seen the chat's last reply: `unknown` (no window has shown the chat since its
 *  reply, or since a restart) keeps it open like `unread`. */
export type BotChatReplySeen = 'seen' | 'unread' | 'unknown'

/** Everything the close rule reads about one chat, read fresh each time. */
export type BotChatCloseFacts = {
  chat: { origin: string; live: string; runningTotal: number; closed: boolean }
  /** A group room's member session: its room owns it. */
  room: boolean
  items: BotChatItemFacts
  /** Waits and automations that run in this chat. */
  waits: number
  /** Its last turn failed and holds its mail until the owner resumes; true when that can't be read. */
  failedTurn: boolean
  /** Mail any of its mailboxes (its lineage, Runs and Dispatch) has not read yet. */
  queuedMail: number
  reply: BotChatReplySeen
}

export type BotChatCloseBlocker =
  | 'not-side'
  | 'room'
  | 'closed'
  | 'no-items'
  | 'open-items'
  | 'workers'
  | 'busy'
  | 'waits'
  | 'failed-turn'
  | 'mail'
  | 'reply-unseen'

/** Why the chat must stay open, or null when every item it drove is done or canceled, nothing in it
 *  still runs, asks, waits or has mail coming, and the owner has seen its last reply. */
export function botChatCloseBlocker(facts: BotChatCloseFacts): BotChatCloseBlocker | null {
  const { chat, items } = facts
  if (chat.origin !== 'side') {
    return 'not-side'
  }
  if (facts.room) {
    return 'room'
  }
  if (chat.closed) {
    return 'closed'
  }
  if (items.total === 0) {
    return 'no-items'
  }
  if (items.open > 0) {
    return 'open-items'
  }
  if (chat.runningTotal > 0) {
    return 'workers'
  }
  if (chat.live !== 'idle') {
    return 'busy'
  }
  if (facts.waits > 0) {
    return 'waits'
  }
  if (facts.failedTurn) {
    return 'failed-turn'
  }
  if (facts.queuedMail > 0) {
    return 'mail'
  }
  return facts.reply === 'seen' ? null : 'reply-unseen'
}

/** Changes when an item is added, reopened or closed again, so a Keep open made against an older set
 *  stops applying. */
export function botChatItemStamp(items: BotChatItemFacts): string {
  return `${items.total}:${items.open}:${items.lastClosedAt ?? 0}:${items.closeSum}`
}

/** One chat of one bot: chat ids are per bot. */
export function botChatAutoCloseKey(botId: string, chatId: string): string {
  return `${botId}\u0000${chatId}`
}

/** The host's answer, read leniently: anything unknown is no countdown. */
export function readBotChatAutoCloseView(value: unknown): BotChatAutoCloseView | null {
  if (!value || typeof value !== 'object' || !('phase' in value)) {
    return null
  }
  if (value.phase === 'held' || value.phase === 'kept') {
    return { phase: value.phase }
  }
  return value.phase === 'counting' &&
    'closesAt' in value &&
    typeof value.closesAt === 'number' &&
    Number.isFinite(value.closesAt)
    ? { phase: 'counting', closesAt: value.closesAt }
    : null
}

/** A desktop holds a chat in front of a focused window while it counts down or is paused, and while it
 *  doesn't know (its last read of the host failed), so a missed countdown never closes a chat in use;
 *  never once it is kept open. Unsent messages hold from every open tab (BotChatDraftHolds). */
export function botChatAutoCloseHolds(input: {
  view: BotChatAutoCloseView | null
  /** The host's last answer was read; false until it is, and after a failed read. */
  viewKnown: boolean
  visible: boolean
  focused: boolean
}): boolean {
  const mayClose = !input.viewKnown || (input.view !== null && input.view.phase !== 'kept')
  return mayClose && input.visible && input.focused
}
