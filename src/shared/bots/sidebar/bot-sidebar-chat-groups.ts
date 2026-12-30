import type { WorktreeStatus } from '../../worktree/row-display/worktree-status-rollup'
import { chatPaneKey } from '../../agent-session/view/chat-pane-address'
import { LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'
import {
  CHAT_TREE_CAPS,
  type BotChatTreeChat,
  type BotChatTreeWorker
} from '../chat-tree/bot-chat-tree'
import { botWorkspaceHostKey } from '../workspaces/bot-workspace-chats'
import { botChatHasActiveWorker, isHiddenBotSidebarChat } from './bot-sidebar-hidden-chats'
import type { BotRowLineChat } from './bot-row-line'

export type BotSidebarChatGroup<T> = { chat: BotChatTreeChat; workspaces: T[] }

export type BotSidebarListedChatsOptions = {
  /** Keep the viewer's own tabless side chats listed after their tab closes. */
  keepSideChats?: boolean
  /** Side chat ids explicitly hidden from the sidebar by the viewer. */
  hiddenChatIds?: ReadonlySet<string>
}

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

/** The chats the sidebar lists: Home, those with an open tab (an older host doesn't say, so its open
 *  chats all list), the viewer's own side chats with an unfinished worker, and — when opted in —
 *  the viewer's own tabless side chats that have not been hidden from the sidebar. */
export function botSidebarListedChats(
  chats: readonly BotChatTreeChat[],
  ownChats?: readonly BotRowLineChat[],
  options?: BotSidebarListedChatsOptions
): BotChatTreeChat[] {
  const ownPanes = new Set(ownChats?.map((chat) => chat.paneKey))
  const keepSideChats = options?.keepSideChats === true
  const hiddenChatIds = options?.hiddenChatIds
  return chats.filter((chat) => {
    if (chat.closed) {
      return false
    }
    if (chat.origin === 'home' || chat.tab !== false) {
      return true
    }
    if (
      chat.origin !== 'side' ||
      chat.homeOf !== undefined ||
      !ownPanes.has(chatPaneKey(chat.liveSessionId ?? chat.chatId))
    ) {
      return false
    }
    if (botChatHasActiveWorker(chat)) {
      return true
    }
    return keepSideChats && !isHiddenBotSidebarChat(chat, hiddenChatIds)
  })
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

export type BotSidebarWorkspaceLike = {
  id: string
  hostId?: string
  /** `how: 'created'` keeps an idle line of an unlisted chat out of Home Chat, so callers must pass it. */
  botOwner?: { how?: string; released?: true; originChatSessionId?: string }
  /** A pinned line always lists, so callers must pass it. */
  isPinned?: boolean
}

function workspaceHostKey(workspace: BotSidebarWorkspaceLike): string {
  return workspace.hostId ?? LOCAL_EXECUTION_HOST_ID
}

/** Translates a host emitted by the bot's runtime (`local` means `botHostId`) into viewer host coordinates. */
function botRuntimeHostToViewer(host: string, botHostId: string): string {
  return host === LOCAL_EXECUTION_HOST_ID ? botHostId : host
}

/** Maps each chat's root id and current /clear successor session id to its root chatId. */
export function botChatIdBySession(
  chats: readonly Pick<BotChatTreeChat, 'chatId' | 'liveSessionId'>[]
): Map<string, string> {
  const bySession = new Map<string, string>()
  for (const chat of chats) {
    bySession.set(chat.chatId, chat.chatId)
    if (chat.liveSessionId) {
      bySession.set(chat.liveSessionId, chat.chatId)
    }
  }
  return bySession
}

function addHostClaim(map: Map<string, Set<string>>, worktreeId: string, host: string): void {
  const hosts = map.get(worktreeId)
  if (hosts) {
    hosts.add(host)
  } else {
    map.set(worktreeId, new Set([host]))
  }
}

/** Host-aware origin chat resolver: unpaginated host Dispatch > durable CLI origin > unambiguous workspaceChats (#70885). */
export function createWorkspaceOriginChatResolver(
  chats: readonly BotChatTreeChat[],
  workspaces: readonly BotSidebarWorkspaceLike[],
  workspaceChats: Readonly<Record<string, string>>,
  workspaceChatsByHost?: Readonly<Record<string, string>>,
  botHostId: string = LOCAL_EXECUTION_HOST_ID
): (workspace: BotSidebarWorkspaceLike) => string | undefined {
  const chatIdBySession = botChatIdBySession(chats)
  const hostsById = new Map<string, Set<string>>()
  for (const workspace of workspaces) {
    addHostClaim(hostsById, workspace.id, workspaceHostKey(workspace))
  }
  const viewerDispatchByHost = workspaceChatsByHost ? new Map<string, string>() : null
  if (workspaceChatsByHost && viewerDispatchByHost) {
    for (const [key, chatId] of Object.entries(workspaceChatsByHost)) {
      const sep = key.indexOf('\0')
      if (sep > 0) {
        const host = botRuntimeHostToViewer(key.slice(0, sep), botHostId)
        const worktreeId = key.slice(sep + 1)
        addHostClaim(hostsById, worktreeId, host)
        viewerDispatchByHost.set(botWorkspaceHostKey(host, worktreeId), chatId)
      }
    }
  }
  // Fallback Dispatch index only used when talking to an older host without `workspaceChatsByHost`.
  const visibleDispatchByHost = workspaceChatsByHost
    ? null
    : new Map<string, { chatId: string; at: number }>()
  for (const chat of chats) {
    for (const worker of [...chat.running, ...chat.finished]) {
      const worktreeId = worker.worktreeId ?? worker.placedWorktreeId
      if (!worktreeId) {
        continue
      }
      const host = botRuntimeHostToViewer(worker.hostId ?? LOCAL_EXECUTION_HOST_ID, botHostId)
      addHostClaim(hostsById, worktreeId, host)
      if (!visibleDispatchByHost || !worker.dispatchId) {
        continue
      }
      const key = botWorkspaceHostKey(host, worktreeId)
      const at = worker.settledAt ?? worker.startedAt
      const current = visibleDispatchByHost.get(key)
      if (!current || current.at < at) {
        visibleDispatchByHost.set(key, { chatId: chat.chatId, at })
      }
    }
  }
  return (workspace) => {
    const host = workspaceHostKey(workspace)
    const hostKey = botWorkspaceHostKey(host, workspace.id)
    const multiHost = (hostsById.get(workspace.id)?.size ?? 0) > 1
    if (viewerDispatchByHost) {
      const match = viewerDispatchByHost.get(hostKey)
      if (match !== undefined) {
        return match
      }
    } else if (!multiHost && Object.hasOwn(workspaceChats, workspace.id)) {
      return workspaceChats[workspace.id]
    } else {
      const visibleDispatch = visibleDispatchByHost?.get(hostKey)
      if (visibleDispatch) {
        return visibleDispatch.chatId
      }
    }
    const owner = workspace.botOwner
    if (owner?.originChatSessionId && !owner.released) {
      const resolved = chatIdBySession.get(owner.originChatSessionId)
      if (resolved !== undefined) {
        return resolved
      }
      // Hidden worker origins on the bot's own host remap to their starter in `workspaceChats`; deleted/other-host origins fall back to Home.
      if (host !== botHostId || multiHost) {
        return undefined
      }
    }
    // Suppress host-unqualified fallback whenever multiple hosts claim the same workspace id, or
    // for workspaces outside the bot's own host when complete `workspaceChatsByHost` was supplied.
    if (multiHost || (viewerDispatchByHost && host !== botHostId)) {
      return undefined
    }
    return workspaceChats[workspace.id]
  }
}

/** The sidebar's chats (`botSidebarListedChats`) in the panel's order, each with the bot workspaces its
 *  workers have, live ones first. One whose chat is not listed goes under Home Chat, except one the bot
 *  created: it is left out unless it is pinned or the viewer's own work in it is live. */
export function groupBotWorkspacesByChat<T extends BotSidebarWorkspaceLike>(
  chats: readonly BotChatTreeChat[],
  workspaces: readonly T[],
  workspaceChats: Readonly<Record<string, string>>,
  lineLive: BotLineLive = EMPTY_LINE_LIVE,
  workspaceChatsByHost?: Readonly<Record<string, string>>,
  botHostId?: string,
  open: readonly BotChatTreeChat[] = botSidebarListedChats(chats)
): BotSidebarChatGroup<T>[] {
  const listed = [
    ...open.filter((chat) => chat.origin === 'home'),
    ...open.filter((chat) => chat.origin !== 'home')
  ]
  const groups = listed.map((chat): BotSidebarChatGroup<T> => ({ chat, workspaces: [] }))
  const byChatId = new Map(groups.map((group) => [group.chat.chatId, group]))
  const resolveOriginChat = createWorkspaceOriginChatResolver(
    chats,
    workspaces,
    workspaceChats,
    workspaceChatsByHost,
    botHostId
  )
  // Within a chat, a workspace waiting on the owner leads, then running ones; Smart order otherwise.
  const ranked = rankBotWorkspacesByLive(chats, workspaces, lineLive)
  const homeId = chats.find((chat) => chat.origin === 'home' && !chat.closed)?.chatId
  const home = homeId === undefined ? undefined : byChatId.get(homeId)
  for (const workspace of ranked) {
    const chatId = resolveOriginChat(workspace) ?? homeId
    if (chatId === undefined) {
      continue
    }
    // Of the bot's own, only the viewer's live ones move: a teammate's running one stays with its chat.
    const staysInChatsTab =
      workspace.botOwner?.how === 'created' && !workspace.isPinned && !lineLive.has(workspace.id)
    const group = byChatId.get(chatId) ?? (staysInChatsTab ? undefined : home)
    group?.workspaces.push(workspace)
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
