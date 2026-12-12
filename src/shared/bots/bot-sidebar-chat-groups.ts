import type { WorktreeStatus } from '../worktree/row-display/worktree-status-rollup'
import { CHAT_TREE_CAPS, type BotChatTreeChat, type BotChatTreeWorker } from './bot-chat-tree'

export type BotSidebarChatGroup<T> = { chat: BotChatTreeChat; workspaces: T[] }

/** A shared agent's chats with `tab` as this computer has them: the host's tabs are its owner's, so
 *  a chat has one here when a tab of it (or of its /clear successor) is open here. */
export function withViewerChatTabs(
  chats: readonly BotChatTreeChat[],
  openSessionIds: ReadonlySet<string>
): BotChatTreeChat[] {
  return chats.map((chat) => ({
    ...chat,
    tab:
      openSessionIds.has(chat.chatId) ||
      (chat.liveSessionId !== undefined && openSessionIds.has(chat.liveSessionId))
  }))
}

/** The chats the sidebar lists: Home always, on any agent, owned or shared, made yet or not; the rest
 *  only with an open tab (an older host doesn't say, so its open chats all list). */
export function botSidebarListedChats(
  chats: readonly BotChatTreeChat[],
  linkedChats?: ReadonlySet<string>
): BotChatTreeChat[] {
  return chats.filter(
    (chat) =>
      !chat.closed &&
      (chat.origin === 'home' || chat.tab !== false || linkedChats?.has(chat.chatId))
  )
}

/** The viewer's own live lines: 0 while one waits on the owner, 1 while one works. */
export type BotLineLive = ReadonlyMap<string, 0 | 1>

export const EMPTY_LINE_LIVE: BotLineLive = new Map()

const LINE_LIVE_RANK: Partial<Record<WorktreeStatus, 0 | 1>> = {
  permission: 0,
  working: 1,
  monitoring: 1
}

/** The lines live as the fold counts them (failed aside): 0 while one needs you, 1 while one works. */
export function botLineLive(
  statuses: Iterable<readonly [id: string, status: WorktreeStatus]>
): BotLineLive {
  const live = new Map<string, 0 | 1>()
  for (const [id, status] of statuses) {
    const rank = LINE_LIVE_RANK[status]
    if (rank !== undefined) {
      live.set(id, rank)
    }
  }
  return live.size > 0 ? live : EMPTY_LINE_LIVE
}

/** The sidebar's chats (`botSidebarListedChats`) in the panel's order, each with the bot workspaces its
 *  workers have, live ones first. One no chat has goes under Home Chat; one whose chat is not listed is
 *  left out, unless the viewer's own work in it is live: then it goes under Home Chat too. */
export function groupBotWorkspacesByChat<T extends { id: string }>(
  chats: readonly BotChatTreeChat[],
  workspaces: readonly T[],
  workspaceChats: Readonly<Record<string, string>>,
  lineLive: BotLineLive = EMPTY_LINE_LIVE,
  linkedChats?: ReadonlySet<string>
): BotSidebarChatGroup<T>[] {
  const open = botSidebarListedChats(chats, linkedChats)
  const listed = [
    ...open.filter((chat) => chat.origin === 'home'),
    ...open.filter((chat) => chat.origin !== 'home')
  ]
  const groups = listed.map((chat): BotSidebarChatGroup<T> => ({ chat, workspaces: [] }))
  const byChatId = new Map(groups.map((group) => [group.chat.chatId, group]))
  // Within a chat, a workspace waiting on the owner leads, then running ones; Smart order otherwise.
  const ranked = rankBotWorkspacesByLive(chats, workspaces, lineLive)
  const homeId = chats.find((chat) => chat.origin === 'home' && !chat.closed)?.chatId
  // Only the viewer's own live lines move: a teammate's running worker stays with its chat.
  const home = homeId === undefined ? undefined : byChatId.get(homeId)
  for (const workspace of ranked) {
    const chatId = workspaceChats[workspace.id] ?? homeId
    const group = chatId === undefined ? undefined : byChatId.get(chatId)
    ;(group ?? (lineLive.has(workspace.id) ? home : undefined))?.workspaces.push(workspace)
  }
  return groups
}

/** The workspaces with any a worker waits on the owner in first, then running ones, else in given order. */
export function rankBotWorkspacesByLive<T extends { id: string }>(
  chats: readonly BotChatTreeChat[],
  workspaces: readonly T[],
  lineLive: BotLineLive = EMPTY_LINE_LIVE
): T[] {
  const rank = liveWorkspaceRanks(chats, lineLive)
  return [...workspaces].sort((a, b) => (rank.get(a.id) ?? 2) - (rank.get(b.id) ?? 2))
}

/** Each live workspace's rank: 0 when a worker in it (or the viewer's line) waits on the owner, 1 while one runs. */
function liveWorkspaceRanks(
  chats: readonly BotChatTreeChat[],
  lineLive: BotLineLive
): Map<string, number> {
  const rank = new Map<string, number>(lineLive)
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

/** The workspaces some worker still runs or waits in, or the viewer's own line is live in. */
export function botLiveWorkspaceIds(
  chats: readonly BotChatTreeChat[],
  lineLive: BotLineLive = EMPTY_LINE_LIVE
): ReadonlySet<string> {
  return new Set(liveWorkspaceRanks(chats, lineLive).keys())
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
