import type { BotChatTreeChat } from './bot-chat-tree'

/** A Home Chat's name is pinned by the host (it re-applies Home's own name), so a rename would not stick. */
export function botChatOffersRename(chat: Pick<BotChatTreeChat, 'origin'>): boolean {
  return chat.origin !== 'home'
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
