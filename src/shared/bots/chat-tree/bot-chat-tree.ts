// A bot's chats with the workers each one started nested under it: the Activity panel's and sidebar's one list.
import {
  CONNECTOR_SOURCE_NAMES,
  type ConnectorSource
} from '../../connectors/external-conversation-link'
import { isBotGroupMemberSession } from '../groups/bot-group'
import {
  botChatEffectiveLive,
  botChatTreeWorkerCanBeUsageLimitStopped,
  botChatTreeWorkerIsStopped,
  type BotChatStoppedWorktrees
} from './bot-chat-live'

/** What a chat row's icon shows: Home Chat, an outside thread's mark, an automation or a side chat. */
export type BotChatOrigin = 'home' | ConnectorSource | 'automation' | 'side'

/** Whether the chat's origin is a connector source (its icon and name come from CONNECTOR_SOURCE_*). */
export function isConnectorChatOrigin(origin: string): origin is ConnectorSource {
  return Object.hasOwn(CONNECTOR_SOURCE_NAMES, origin)
}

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
  /** With `replying`: its reply has ended and only its own background task runs. Absent from older
   *  hosts, which leave such a chat at `replying`. */
  waitsOnBackground?: true
  /** An open, unsnoozed item of this chat's is in Needs you. Absent from older hosts. */
  itemNeedsYou?: true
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
  /** Its automation's id, when its host is certain it is a run that ended well in a chat nothing else
   *  wrote in: only such runs may fold. Absent from older hosts. */
  foldableRunOf?: string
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
  /** Host-qualified Dispatch placement (`${hostId}\0${worktreeId}` -> chatId), unpaginated; absent from older hosts. */
  workspaceChatsByHost?: Record<string, string>
  /** What each existing workspace's worker was asked to do, by the same host-qualified key; absent from older hosts. */
  workspaceTasks?: Record<string, BotWorkspaceTask>
  /** The host could not open its saved chats, so `chats` holds only what is known without them; absent from older hosts. */
  chatsUnread?: boolean
  /** Earliest `snoozed_until` (host epoch ms) among open `needs_you` items of the bot still snoozed; absent when none. */
  itemNeedsYouWakeAt?: number
  /** Remaining ms in the host's clock domain until `bots.chatTree` should re-read for snoozed `needs_you` items. */
  itemNeedsYouWakeInMs?: number
}

export type BotWorkspaceTask = {
  /** The first task of the newest worker there: a follow-up ("one more round") rarely says what the work is. */
  title: string
  /** The newest task, when it is not the first. */
  latest?: string
}

export const CHAT_TREE_CAPS = {
  runningShown: 5,
  finishedShown: 2,
  step: 8
} as const

/** A chat, one of its workers, or one of its items waits on the owner. */
function waitsOnOwner(chat: BotChatTreeChat): boolean {
  return botChatEffectiveLive(chat) === 'needs-you'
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
  if (chatIsGoing(chat)) {
    return 2
  }
  return 3
}

/** Home pinned, then chats waiting on the owner, then ones replying or with a
 *  worker running, then newest; closed last. */
export function orderBotChats(chats: readonly BotChatTreeChat[]): BotChatTreeChat[] {
  return [...chats].sort((a, b) => orderRank(a) - orderRank(b) || b.lastActiveAt - a.lastActiveAt)
}

/** Something in it runs, replies or waits on the owner. */
export function chatIsGoing(chat: BotChatTreeChat): boolean {
  return chat.live !== 'idle' || chat.runningTotal > 0 || chat.itemNeedsYou === true
}

/** A chat's workers waiting on the owner. */
export function chatWaitingCount(chat: BotChatTreeChat): number {
  return chat.running.filter((worker) => worker.state === 'needs-you').length
}

export function botChatTreeWorkerIsWorking(worker: BotChatTreeWorker): boolean {
  return (
    botChatTreeWorkerCanBeUsageLimitStopped(worker) && !worker.waitsOnBackground && !worker.idle
  )
}

/** A chat's workers still working, using the available rows to exclude resting or usage-limit-stopped workers. */
export function chatRunningCount(
  chat: Pick<BotChatTreeChat, 'running' | 'runningTotal'>,
  stoppedWorktrees?: BotChatStoppedWorktrees,
  botHostId?: string
): number {
  const notRunning = chat.running.filter(
    (worker) =>
      !botChatTreeWorkerIsWorking(worker) ||
      botChatTreeWorkerIsStopped(worker, stoppedWorktrees, botHostId)
  ).length
  return Math.max(0, chat.runningTotal - notRunning)
}

/** What a folded chat's line counts: its workers waiting on the owner and still running. */
export type ChatFoldCounts = { waiting: number; running: number }

/** A folded chat's live counts; null when nothing runs, so the row shows its time. */
export function chatFoldCounts(
  chat: BotChatTreeChat,
  stoppedWorktrees?: BotChatStoppedWorktrees,
  botHostId?: string
): ChatFoldCounts | null {
  const waiting = chatWaitingCount(chat)
  const running = chatRunningCount(chat, stoppedWorktrees, botHostId)
  return waiting > 0 || running > 0 ? { waiting, running } : null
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

/** '1 needs you · 3 running' in the reader's language; a zero count drops out. Waiting is an item
 *  status for work waiting on something else, so workers asking the owner say Needs you. */
export function chatFoldSummary(t: BotChatTranslate, counts: ChatFoldCounts): string {
  const { waiting, running } = counts
  return [
    waiting > 0 ? t('bots.chats.needsYouCount', '{{count}} needs you', { count: waiting }) : null,
    running > 0 ? t('bots.chats.runningCount', '{{count}} running', { count: running }) : null
  ]
    .filter(Boolean)
    .join(' · ')
}

/** A manual fold; a chat with none starts folded. */
export type BotChatFold = 'open' | 'folded'

/** Prefix shared by every chat fold key of one bot on one host. */
export function botChatFoldPrefix(hostId: string, botId: string): string {
  return `${hostId}\u0000${botId}\u0000`
}

/** One chat of one bot on one host: bot ids are per host, chat ids per bot. */
export function botChatFoldKey(hostId: string, botId: string, chatId: string): string {
  return `${botChatFoldPrefix(hostId, botId)}${chatId}`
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
  T extends {
    chats: BotChatTreeChat[]
    workspaceChats: Readonly<Record<string, string>>
    workspaceChatsByHost?: Readonly<Record<string, string>>
  }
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
    ...(home.itemNeedsYou || rooms.some((chat) => chat.itemNeedsYou)
      ? { itemNeedsYou: true as const }
      : {}),
    running: [...home.running, ...rooms.flatMap((chat) => chat.running)].sort(
      (a, b) => Number(b.state === 'needs-you') - Number(a.state === 'needs-you')
    ),
    runningTotal: rooms.reduce((sum, chat) => sum + chat.runningTotal, home.runningTotal),
    finished: [...home.finished, ...moved].sort(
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
  const workspaceChatsByHost = tree.workspaceChatsByHost
    ? Object.fromEntries(
        Object.entries(tree.workspaceChatsByHost).map(([workspace, chatId]) => [
          workspace,
          roomIds.has(chatId) ? home.chatId : chatId
        ])
      )
    : undefined
  return {
    ...tree,
    chats: tree.chats.flatMap((chat) =>
      roomIds.has(chat.chatId) ? [] : chat === home ? [merged] : [chat]
    ),
    workspaceChats,
    ...(workspaceChatsByHost ? { workspaceChatsByHost } : {})
  }
}
