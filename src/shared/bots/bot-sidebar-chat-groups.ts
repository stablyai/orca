import type { WorktreeBotChat } from './worktree-bot-chat'
import { CHAT_TREE_CAPS, type BotChatTreeChat, type BotChatTreeWorker } from './bot-chat-tree'

export type BotSidebarChatGroup<T> = { chat: BotChatTreeChat; workspaces: T[] }

/** The chats the sidebar lists: only those with an open tab; an older host doesn't say, so its open chats all list. */
export function botSidebarListedChats(chats: readonly BotChatTreeChat[]): BotChatTreeChat[] {
  return chats.filter((chat) => !chat.closed && chat.tab !== false)
}

type WorkspaceChatPlacement = { id: string; botChat?: WorktreeBotChat }

function explicitWorkspaceChat(
  workspace: WorkspaceChatPlacement,
  botHomeWorkspaceId?: string
): string | undefined {
  const assigned = workspace.botChat
  return assigned?.chatId && assigned.homeWorkspaceId === botHomeWorkspaceId
    ? assigned.chatId
    : undefined
}

export function assignedWorkspaceChat(
  workspace: WorkspaceChatPlacement,
  workspaceChats: Readonly<Record<string, string>>,
  botHomeWorkspaceId?: string
): string | undefined {
  return explicitWorkspaceChat(workspace, botHomeWorkspaceId) ?? workspaceChats[workspace.id]
}

export function botWorkspaceChatReader(
  chats: readonly BotChatTreeChat[],
  workspaceChats: Readonly<Record<string, string>>,
  botHomeWorkspaceId?: string
): (workspace: WorkspaceChatPlacement) => string | undefined {
  const homeId = chats.find((chat) => chat.origin === 'home' && !chat.closed)?.chatId
  const listed = new Set(botSidebarListedChats(chats).map((chat) => chat.chatId))
  return (workspace) => {
    const assigned = explicitWorkspaceChat(workspace, botHomeWorkspaceId)
    if (assigned) {
      return listed.has(assigned) ? assigned : homeId
    }
    return workspaceChats[workspace.id] ?? homeId
  }
}

/** The sidebar's chats (those with an open tab) in the panel's order, each with the bot workspaces its
 *  workers have, live ones first. One no chat has goes under Home Chat; one whose chat has no tab is left out. */
export function groupBotWorkspacesByChat<T extends { id: string; botChat?: WorktreeBotChat }>(
  chats: readonly BotChatTreeChat[],
  workspaces: readonly T[],
  workspaceChats: Readonly<Record<string, string>>,
  botHomeWorkspaceId?: string
): BotSidebarChatGroup<T>[] {
  const open = botSidebarListedChats(chats)
  const listed = [
    ...open.filter((chat) => chat.origin === 'home'),
    ...open.filter((chat) => chat.origin !== 'home')
  ]
  const groups = listed.map((chat): BotSidebarChatGroup<T> => ({ chat, workspaces: [] }))
  const byChatId = new Map(groups.map((group) => [group.chat.chatId, group]))
  // Within a chat, a workspace waiting on the owner leads, then running ones; Smart order otherwise.
  const ranked = rankBotWorkspacesByLive(chats, workspaces)
  const chatOf = botWorkspaceChatReader(chats, workspaceChats, botHomeWorkspaceId)
  for (const workspace of ranked) {
    const chatId = chatOf(workspace)
    ;(chatId === undefined ? undefined : byChatId.get(chatId))?.workspaces.push(workspace)
  }
  return groups
}

/** The workspaces with any a worker waits on the owner in first, then running ones, else in given order. */
export function rankBotWorkspacesByLive<T extends { id: string }>(
  chats: readonly BotChatTreeChat[],
  workspaces: readonly T[]
): T[] {
  const rank = liveWorkspaceRanks(chats)
  return [...workspaces].sort((a, b) => (rank.get(a.id) ?? 2) - (rank.get(b.id) ?? 2))
}

/** Each live workspace's rank: 0 when a worker in it waits on the owner, 1 while one runs. */
function liveWorkspaceRanks(chats: readonly BotChatTreeChat[]): Map<string, number> {
  const rank = new Map<string, number>()
  for (const chat of chats) {
    for (const worker of chat.running) {
      if (worker.worktreeId) {
        const next = worker.state === 'needs-you' ? 0 : 1
        rank.set(worker.worktreeId, Math.min(next, rank.get(worker.worktreeId) ?? next))
      }
    }
  }
  return rank
}

/** The workspaces some worker still runs or waits in. */
export function botLiveWorkspaceIds(chats: readonly BotChatTreeChat[]): ReadonlySet<string> {
  return new Set(liveWorkspaceRanks(chats).keys())
}

/** A chat's lines on the left: every live one, then the last finished few, then steps of 8. Lines come
 *  live first, as `groupBotWorkspacesByChat` orders them. */
export function chatLinesLimit(
  lines: readonly { id: string }[],
  liveIds: ReadonlySet<string>,
  steps: number
): number {
  const live = lines.filter((line) => liveIds.has(line.id)).length
  return live + CHAT_TREE_CAPS.finishedShown + steps * CHAT_TREE_CAPS.step
}

export type BotSidebarLineNote = 'handed-over' | 'from-closed-chat'

/** Each workspace's note from its newest loaded worker: a hand-over or a closed chat's still-running worker. */
export function botSidebarLineNotes(
  chats: readonly BotChatTreeChat[]
): Map<string, BotSidebarLineNote> {
  const newest = new Map<string, BotChatTreeWorker>()
  for (const chat of chats) {
    for (const worker of [...chat.running, ...chat.finished]) {
      const seen = worker.worktreeId ? newest.get(worker.worktreeId) : undefined
      if (worker.worktreeId && (!seen || worker.startedAt > seen.startedAt)) {
        newest.set(worker.worktreeId, worker)
      }
    }
  }
  const notes = new Map<string, BotSidebarLineNote>()
  for (const [worktreeId, worker] of newest) {
    if (worker.note === 'handed-over' || worker.note === 'from-closed-chat') {
      notes.set(worktreeId, worker.note)
    }
  }
  return notes
}
