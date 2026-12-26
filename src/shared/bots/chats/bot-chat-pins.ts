// The chats each person keeps at the top of a bot's Chats list. One list per person on the bot's
// record, so the host that runs the bot is the only owner and all of a person's devices agree.
import type { Bot } from '../../bot-types'
import { botChatOffersDelete, type BotChatTreeChat } from '../chat-tree/bot-chat-tree'
import { botHomeKey, type BotHomeOf } from './bot-home-of'
import { botShareUsable } from '../sharing/bot-team-shares'

type PinnedBot = Pick<Bot, 'chatPins' | 'shares'>

/** The change that pins or unpins a chat for `person`; null when it already is so. */
export function botChatPinChange(
  bot: PinnedBot,
  person: BotHomeOf,
  chatId: string,
  pinned: boolean
): Pick<Bot, 'chatPins'> | null {
  const key = botHomeKey(person)
  const mine = bot.chatPins?.[key] ?? []
  if (mine.includes(chatId) === pinned) {
    return null
  }
  const next = pinned ? [...mine, chatId] : mine.filter((id) => id !== chatId)
  return { chatPins: { ...bot.chatPins, [key]: next } }
}

/** Whether anyone still on the bot pinned one of these ids of a chat, which keeps it from closing by itself. */
export function botChatPinnedByAnyone(
  bot: PinnedBot | undefined,
  chatIds: ReadonlySet<string>
): boolean {
  const people: BotHomeOf[] = [
    'owner',
    ...(bot?.shares ?? []).flatMap((share) =>
      share.kind === 'account' && botShareUsable(share) ? [{ accountId: share.accountId }] : []
    )
  ]
  return people.some((person) => bot?.chatPins?.[botHomeKey(person)]?.some((id) => chatIds.has(id)))
}

/** Everyone's pins without a deleted chat's; the same object when none named it. */
export function withoutBotChatPins(
  pins: Bot['chatPins'],
  deletedIds: ReadonlySet<string>
): Bot['chatPins'] {
  if (!pins || !Object.values(pins).some((ids) => ids.some((id) => deletedIds.has(id)))) {
    return pins
  }
  return Object.fromEntries(
    Object.entries(pins).map(([key, ids]) => [key, ids.filter((id) => !deletedIds.has(id))])
  )
}

/** Marks each chat `person` can pin with whether they did. Live Homes, which never close, and
 *  terminal-only runs, which have no chat, take no pin. */
export function withBotChatPins<T extends { chats: BotChatTreeChat[] }>(
  read: T,
  bot: PinnedBot | undefined,
  person: BotHomeOf
): T {
  const mine = new Set(bot?.chatPins?.[botHomeKey(person)])
  return {
    ...read,
    chats: read.chats.map((chat) =>
      botChatOffersDelete(chat) ? { ...chat, pinned: mine.has(chat.chatId) } : chat
    )
  }
}
