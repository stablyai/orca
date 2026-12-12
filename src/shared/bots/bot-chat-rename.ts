import type { BotChatTreeChat } from './bot-chat-tree'
import { personHomeName } from './bot-home-of'

/** A Home's title is pinned by the host or computed from its person's name (the owner's Home, a Home not made yet), so a rename would not show. */
export function botChatOffersRename(
  chat: Pick<BotChatTreeChat, 'origin' | 'homeOf' | 'title'>
): boolean {
  if (chat.origin === 'home') {
    return false
  }
  return chat.homeOf === undefined || chat.title !== personHomeName(chat.homeOf)
}

/** The record that owns the row's title: after a /clear it is the live session, not the lineage root. */
export function botChatRenameSessionId(
  chat: Pick<BotChatTreeChat, 'chatId' | 'liveSessionId'>
): string {
  return chat.liveSessionId ?? chat.chatId
}

/** The name to save, or null when the edit is empty or leaves the title as it was. */
export function botChatRenameCommit(current: string, next: string): string | null {
  const trimmed = next.trim()
  return trimmed && trimmed !== current ? trimmed : null
}
