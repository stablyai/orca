// A bot's chats with the workers each one started nested under it: the Activity panel's and sidebar's one list.
import { isBotGroupMemberSession } from './bot-group'

/** What a chat row's icon shows: Home Chat, an outside thread's mark, an automation or a side chat. */
export type BotChatOrigin = 'home' | 'slack' | 'linear' | 'github' | 'automation' | 'side'

export type BotChatTreeWorker = {
  key: string
  title: string
  branch?: string
  /** `unreachable`: open, but its host can't say how it is (out of contact, or no status). */
  state: 'running' | 'needs-you' | 'asking-bot' | 'unreachable' | 'done' | 'failed'
  startedAt: number
  settledAt?: number
  /** `settledAt` is a stand-in (when it was created): its record has no completion time. It orders the
   *  list and pages it; it dates nothing. Absent from older hosts. */
  settledUndated?: true
  worktreeId?: string
  /** Its record couldn't be read: the workspace its Dispatch names, with no host known. It only claims
   *  that id for the fold when two hosts already share it; nothing shows it as the row's workspace. */
  placedWorktreeId?: string
  paneKey?: string
  note?: 'handed-over' | 'from-closed-chat' | 'automation-terminal'
  /** Running, but its turn is over and it waits on background tasks it started. Absent from older hosts. */
  waitsOnBackground?: true
  /** An open Dispatch whose agent finished its turn. Absent on older hosts. */
  idle?: true
  /** Stop and open go through it; absent for a handed-over agent. */
  dispatchId?: string
  /** `runtime:<id>` when the workspace runs on another paired computer. */
  hostId?: string
  /** Where its record places it, relative to the host that answered; absent from older hosts. */
  host?: 'local' | 'remote'
  agent?: string
  summary?: string
  /** Its start failed before an agent ran, so there is no worker to open. Absent from older hosts. */
  neverStarted?: true
  /** A terminal-only automation run, opened as a run rather than a pane. */
  run?: { automationId: string; runId: string }
  /** Whose work it is when not its chat's, by its Run's starter. Absent from older hosts. */
  whose?: BotChatWhose
}

/** A teammate the bot is shared with, by Orca account, as their share names them (name, else email). */
export type BotChatPerson = { accountId: string; name: string }

/** Whose work a chat or worker is: one teammate's, else the owner's (whose workspace runs it). */
export type BotChatWhose = 'owner' | BotChatPerson

export type BotChatTreeChat = {
  chatId: string
  title: string
  origin: BotChatOrigin
  /** The thread's place or the automation's name, e.g. '#orca'. */
  originLabel?: string
  /** Another person's Home Chat, by their name; the row draws a house. Absent from older hosts. */
  homeOf?: string
  live: 'replying' | 'needs-you' | 'idle'
  /** The session running the chat now, when a /clear moved it past `chatId`: its status is keyed
   *  by this id. Absent from older hosts. */
  liveSessionId?: string
  lastActiveAt: number
  /** Filled by each client from its own acks against `turnDone`; the host can't know them. */
  unread: boolean
  /** The chat's finished turn still showing: its status row's pane key and when it finished. */
  turnDone?: { paneKey: string; at: number }
  closed: boolean
  closedAt?: number
  /** Its tab is open where it is viewed: the host's own tabs for the owner; a teammate's client fills
   *  it from its own tabs (`withViewerChatTabs`), since the host never sends its tabs to them. Absent
   *  from an older host. */
  tab?: boolean
  /** A thread the bot started on its own that the owner has not opened yet. */
  unseen?: boolean
  /** A terminal-only automation run, listed as a chat of its own: opening it reveals its terminal. */
  run?: { automationId: string; runId: string; worktreeId?: string; paneKey?: string }
  /** Line 2: the last thing said. */
  preview?: string
  /** The teammate it acts for, on the owner's list; absent for the owner's own and unrecorded chats. */
  person?: BotChatPerson
  /** Everyone else with a worker under it, by each Run's starter, finished ones the rows leave out
   *  included. Absent from older hosts and when there is no one else. */
  workPeople?: BotChatWhose[]
  /** Needs-you first, then newest; up to the page the host was asked for. */
  running: BotChatTreeWorker[]
  runningTotal: number
  /** Newest settled first; the last `finishedShown`, or a later page. */
  finished: BotChatTreeWorker[]
  finishedTotal: number
  /** Of `finishedTotal`, how many failed, for the folded line. */
  failedTotal: number
}

/** `bots.chatTree`'s full read. */
export type BotChatTreeRead = {
  chats: BotChatTreeChat[]
  /** Every workspace under the bot, by the chat it sits under (Home Chat when none has it). */
  workspaceChats: Record<string, string>
}

export const CHAT_TREE_CAPS = {
  runningShown: 5,
  finishedShown: 2,
  step: 8
} as const

/** A chat or one of its workers waits on the owner. */
function waitsOnOwner(chat: BotChatTreeChat): boolean {
  return chat.live === 'needs-you' || chat.running.some((worker) => worker.state === 'needs-you')
}

function orderRank(chat: BotChatTreeChat): number {
  if (chat.origin === 'home' && !chat.closed) {
    return 0
  }
  if (chat.closed) {
    return 4
  }
  if (waitsOnOwner(chat)) {
    return 1
  }
  if (chat.live === 'replying') {
    return 2
  }
  return 3
}

/** Home pinned, then chats waiting on the owner, then replying, then newest; closed last. */
export function orderBotChats(chats: readonly BotChatTreeChat[]): BotChatTreeChat[] {
  return [...chats].sort((a, b) => orderRank(a) - orderRank(b) || b.lastActiveAt - a.lastActiveAt)
}

/** Something in it runs, replies or waits on the owner. */
export function chatIsGoing(chat: BotChatTreeChat): boolean {
  return chat.live !== 'idle' || chat.runningTotal > 0
}

/** A chat's workers waiting on the owner. */
export function chatWaitingCount(chat: BotChatTreeChat): number {
  return chat.running.filter((worker) => worker.state === 'needs-you').length
}

export function botChatTreeWorkerIsWorking(worker: BotChatTreeWorker): boolean {
  return worker.state === 'running' && !worker.waitsOnBackground && !worker.idle
}

/** A chat's workers still working, using the available rows to exclude workers known to be resting. */
export function chatRunningCount(chat: BotChatTreeChat): number {
  const notRunning = chat.running.filter((worker) => !botChatTreeWorkerIsWorking(worker)).length
  return chat.runningTotal - notRunning
}

/** What a chat's row counts: its workers waiting on the owner, stopped on their usage limit, and running. */
export type ChatFoldCounts = { waiting: number; stopped: number; running: number }

/** The workspaces with a session stopped on its usage limit, as a client's status feed says; a Map
 *  or a Set of them fits. */
export type StoppedWorkspaces = {
  has: (workspaceId: string) => boolean
  keys: () => Iterable<string>
}

/** A tree's stopped workspaces, and each chat's from the tree's whole workspace map, so a count never
 *  depends on how many finished workers a surface has paged in. */
export type ChatTreeStops = {
  stopped: StoppedWorkspaces
  byChat: ReadonlyMap<string, readonly string[]>
}

export const NO_CHAT_TREE_STOPS: ChatTreeStops = { stopped: new Set<string>(), byChat: new Map() }

/** What a tree's stops are read against: its chats and its workspace map. */
export type ChatTreeStopsSource = {
  chats: readonly BotChatTreeChat[]
  workspaceChats: Readonly<Record<string, string>>
}

export function chatTreeStops(
  tree: ChatTreeStopsSource,
  stopped: StoppedWorkspaces
): ChatTreeStops {
  // A chat listing a running worker in a workspace holds its stop: the map can still name the chat
  // of an earlier worker there, as when an agent handed over runs under Home in an old chat's place.
  const holder = new Map<string, string>()
  for (const chat of tree.chats) {
    for (const worker of chat.running) {
      if (worker.worktreeId && !holder.has(worker.worktreeId)) {
        holder.set(worker.worktreeId, chat.chatId)
      }
    }
  }
  const byChat = new Map<string, string[]>()
  for (const workspaceId of stopped.keys()) {
    const chatId = holder.get(workspaceId) ?? tree.workspaceChats[workspaceId]
    if (chatId !== undefined) {
      byChat.set(chatId, [...(byChat.get(chatId) ?? []), workspaceId])
    }
  }
  return byChat.size > 0 ? { stopped, byChat } : { stopped, byChat: NO_CHAT_TREE_STOPS.byChat }
}

/** The workspaces a stop count reads for these chats: every one the tree puts under them, and each
 *  listed running worker's. */
export function chatTreeStopWorkspaces(
  chats: readonly BotChatTreeChat[],
  workspaceChats: Readonly<Record<string, string>>
): string[] {
  const chatIds = new Set(chats.map((chat) => chat.chatId))
  const ids = new Set<string>()
  for (const [workspaceId, chatId] of Object.entries(workspaceChats)) {
    if (chatIds.has(chatId)) {
      ids.add(workspaceId)
    }
  }
  for (const chat of chats) {
    for (const worker of chat.running) {
      if (worker.worktreeId) {
        ids.add(worker.worktreeId)
      }
    }
  }
  return [...ids]
}

/** In this order a chat's counts are said, on its open row and its folded line alike. */
export const CHAT_COUNT_ORDER = [
  'waiting',
  'stopped',
  'running'
] as const satisfies readonly (keyof ChatFoldCounts)[]

/** A chat's live counts and its stopped workspaces, as its open row and its folded line both say
 *  them. Stopped: the stops `chatTreeStops` gave the chat, so paging finished workers changes
 *  nothing and a shared workspace counts once; one asking the owner still waits. A stopped worker
 *  that running counts (`botChatTreeWorkerIsWorking`) leaves it; one running doesn't count
 *  (unreachable, idle, waiting on background work) is already out of it, and an unlisted one can't
 *  be told from a finished one, so neither is taken from running. */
export function chatLiveWork(
  chat: BotChatTreeChat,
  stops: ChatTreeStops = NO_CHAT_TREE_STOPS
): { counts: ChatFoldCounts; stoppedWorkspaces: string[] } {
  const runningBy = new Map<string, BotChatTreeWorker>()
  const ids = new Set(stops.byChat.get(chat.chatId))
  for (const worker of chat.running) {
    if (worker.worktreeId) {
      runningBy.set(worker.worktreeId, worker)
    }
  }
  const stoppedWorkspaces = [...ids].filter((id) => runningBy.get(id)?.state !== 'needs-you')
  const stoppedRunning = stoppedWorkspaces.filter((id) => {
    const worker = runningBy.get(id)
    return worker !== undefined && botChatTreeWorkerIsWorking(worker)
  }).length
  return {
    counts: {
      waiting: chatWaitingCount(chat),
      stopped: stoppedWorkspaces.length,
      running: Math.max(0, chatRunningCount(chat) - stoppedRunning)
    },
    stoppedWorkspaces
  }
}

export function chatLiveCounts(chat: BotChatTreeChat, stops?: ChatTreeStops): ChatFoldCounts {
  return chatLiveWork(chat, stops).counts
}

/** A folded chat's live counts; null when nothing waits, is stopped or runs, so the row shows its time. */
export function chatFoldCounts(
  chat: BotChatTreeChat,
  stops?: ChatTreeStops
): ChatFoldCounts | null {
  const counts = chatLiveCounts(chat, stops)
  return counts.waiting + counts.stopped + counts.running > 0 ? counts : null
}

/** Delete chat's rows: a terminal-only run has no chat, and a live Home (the viewer's own, or another
 *  person's by `homeOf`), where the agent's mail and connectors land, stays. */
export function botChatOffersDelete(chat: BotChatTreeChat): boolean {
  return !chat.run && !((chat.origin === 'home' || chat.homeOf !== undefined) && !chat.closed)
}

/** Each client's `t`: the desktop's and the phone's both fit. */
export type BotChatTranslate = (
  key: string,
  fallback: string,
  values?: Record<string, unknown>
) => string

/** '1 needs you · 1 stopped · 3 running' in the reader's language; a zero count drops out. Waiting
 *  is an item status for work waiting on something else, so workers asking the owner say Needs you. */
export function chatFoldSummary(t: BotChatTranslate, counts: ChatFoldCounts): string {
  const said: Record<keyof ChatFoldCounts, (count: number) => string> = {
    waiting: (count) => t('bots.chats.needsYouCount', '{{count}} needs you', { count }),
    stopped: (count) => t('bots.usageLimit.stoppedCount', '{{count}} stopped', { count }),
    running: (count) => t('bots.chats.runningCount', '{{count}} running', { count })
  }
  return CHAT_COUNT_ORDER.filter((kind) => counts[kind] > 0)
    .map((kind) => said[kind](counts[kind]))
    .join(' · ')
}

/** A manual fold; a chat with none starts folded. */
export type BotChatFold = 'open' | 'folded'

/** One chat of one bot on one host: bot ids are per host, chat ids per bot. */
export function botChatFoldKey(hostId: string, botId: string, chatId: string): string {
  return `${hostId}\u0000${botId}\u0000${chatId}`
}

/** Folds kept; the oldest choices go first past this. */
export const BOT_CHAT_FOLDS_MAX = 500

/** The persisted folds with one choice set (or cleared with null), newest last, capped. */
export function withBotChatFold(
  folds: Readonly<Record<string, BotChatFold>>,
  key: string,
  fold: BotChatFold | null
): Record<string, BotChatFold> {
  const next = Object.entries(folds).filter(([existing]) => existing !== key)
  if (fold) {
    next.push([key, fold])
  }
  return Object.fromEntries(next.slice(-BOT_CHAT_FOLDS_MAX))
}

export function normalizeBotChatFolds(value: unknown): Record<string, BotChatFold> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {}
  }
  const entries = Object.entries(value).filter(
    (entry): entry is [string, BotChatFold] => entry[1] === 'open' || entry[1] === 'folded'
  )
  return Object.fromEntries(entries.slice(-BOT_CHAT_FOLDS_MAX))
}

/** The bot's chats as its own lists show them: a group room session belongs to its room, so its row
 *  drops, and its workers move under Home Chat, where anything without a chat goes; every worker that
 *  waits on the owner keeps a row. With no Home Chat to take them, nothing moves. Finished workers
 *  past the room's shown page stay out: Home's Show more reads only Home's. */
export function botOwnChatTree<
  T extends { chats: BotChatTreeChat[]; workspaceChats: Readonly<Record<string, string>> }
>(tree: T): T {
  const rooms = tree.chats.filter((chat) => isBotGroupMemberSession(chat.chatId))
  const home = tree.chats.find((chat) => chat.origin === 'home' && !chat.closed)
  if (rooms.length === 0 || !home) {
    return tree
  }
  const roomIds = new Set(rooms.map((chat) => chat.chatId))
  const moved = rooms.flatMap((chat) => chat.finished)
  const merged: BotChatTreeChat = {
    ...home,
    running: [...home.running, ...rooms.flatMap((chat) => chat.running)].toSorted(
      (a, b) => Number(b.state === 'needs-you') - Number(a.state === 'needs-you')
    ),
    runningTotal: rooms.reduce((sum, chat) => sum + chat.runningTotal, home.runningTotal),
    finished: [...home.finished, ...moved].toSorted(
      (a, b) => (b.settledAt ?? b.startedAt) - (a.settledAt ?? a.startedAt)
    ),
    finishedTotal: home.finishedTotal + moved.length,
    failedTotal: home.failedTotal + moved.filter((worker) => worker.state === 'failed').length
  }
  const workspaceChats = Object.fromEntries(
    Object.entries(tree.workspaceChats).map(([workspace, chatId]) => [
      workspace,
      roomIds.has(chatId) ? home.chatId : chatId
    ])
  )
  return {
    ...tree,
    chats: tree.chats.flatMap((chat) =>
      roomIds.has(chat.chatId) ? [] : chat === home ? [merged] : [chat]
    ),
    workspaceChats
  }
}
