// Which chat each of a bot's workspaces sits under, for `bots.chatTree`.
import type { BotChatTreeExtra, BotChatTreePlaced } from './bot-chat-tree-model'

/** The chat a workspace no Dispatch ran in sits under: the bot chat whose turn created it
 *  (`botOwner.chatId`) while that chat is one of the bot's, else none (Home). */
export function botWorkspaceCreatorChat(
  creatorChatId: string | undefined,
  chatIds: ReadonlySet<string>
): string | undefined {
  return creatorChatId !== undefined && chatIds.has(creatorChatId) ? creatorChatId : undefined
}

/** Each workspace under the chat of its newest Dispatch; one no Dispatch ran in sits under the chat
 *  that created it (`creatorChats`, already checked by `botWorkspaceCreatorChat`), else Home. */
export function botWorkspaceChats(
  placed: readonly BotChatTreePlaced[],
  extras: readonly BotChatTreeExtra[],
  home: string,
  homeWorkspaceIds: readonly string[] = [],
  creatorChats: ReadonlyMap<string, string> = new Map()
): Record<string, string> {
  const newest = new Map<string, { chatId: string; at: number }>()
  const consider = (worktreeId: string | null | undefined, chatId: string, at: number): void => {
    const current = worktreeId ? newest.get(worktreeId) : undefined
    if (worktreeId && (!current || current.at < at)) {
      newest.set(worktreeId, { chatId, at })
    }
  }
  for (const { dispatch, chatId } of placed) {
    consider(dispatch.worktreeId, chatId, dispatch.at)
  }
  // A workspace a Dispatch ran in stays with that Dispatch's chat, whatever else works there later.
  const placedWorktrees = new Set(newest.keys())
  const unplacedChat = (worktreeId: string): string => creatorChats.get(worktreeId) ?? home
  for (const extra of extras) {
    const worktreeId = extra.worker.worktreeId
    if (worktreeId && !placedWorktrees.has(worktreeId)) {
      consider(worktreeId, unplacedChat(worktreeId), extra.at)
    }
  }
  const map: Record<string, string> = {}
  for (const worktreeId of homeWorkspaceIds) {
    map[worktreeId] = unplacedChat(worktreeId)
  }
  for (const [worktreeId, { chatId }] of newest) {
    map[worktreeId] = chatId
  }
  return map
}

/** `workspaceChats` plus each workspace the host placed nowhere (a paired server's: the host has no
 *  record of it) under the chat its own `botOwner` says created it. */
export function withWorkspaceCreatorChats(
  chats: readonly { chatId: string }[],
  workspaceChats: Readonly<Record<string, string>>,
  workspaces: readonly { id: string; botOwner?: { chatId?: string; released?: true } }[]
): Readonly<Record<string, string>> {
  const chatIds = new Set(chats.map((chat) => chat.chatId))
  let merged: Record<string, string> | undefined
  for (const workspace of workspaces) {
    const owner = workspace.botOwner
    const chatId =
      workspaceChats[workspace.id] === undefined && !owner?.released
        ? botWorkspaceCreatorChat(owner?.chatId, chatIds)
        : undefined
    if (chatId) {
      merged ??= { ...workspaceChats }
      merged[workspace.id] = chatId
    }
  }
  return merged ?? workspaceChats
}
