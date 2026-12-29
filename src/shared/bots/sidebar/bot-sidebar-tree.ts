// A bot's chats in the left list with the workspaces their workers made: one model the desktop sidebar
// and the phone's host list both draw, so order, folds, paging and trailing text never diverge.
import { shownRowCount } from '../../list-overflow'
import {
  botChatTreeWorkerIsWorking,
  CHAT_TREE_CAPS,
  chatFoldCounts,
  type BotChatFold,
  type BotChatTranslate,
  type BotChatTreeChat,
  type BotChatTreeRead,
  type ChatFoldCounts
} from '../chat-tree/bot-chat-tree'
import { LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'
import type { WorktreeStatus } from '../../worktree/row-display/worktree-status-rollup'
import type { Worktree } from '../../worktree/types'
import { botWorkerTasks } from '../work/bot-worker-title'
import {
  botLiveWorkspaceIds,
  botSidebarLineNotes,
  createWorkspaceOriginChatResolver,
  groupBotWorkspacesByChat,
  EMPTY_LINE_LIVE,
  type BotLineLive,
  type BotSidebarLineNote,
  type BotSidebarWorkspaceLike
} from './bot-sidebar-chat-groups'

/** What a chat row's right edge says: a folded chat's live counts, else its time; nothing while it replies. */
export type BotSidebarChatTrailing =
  | { kind: 'summary'; counts: ChatFoldCounts }
  | { kind: 'time'; at: number }

/** A chat's fold of finished workers: how many lines its next step adds. */
export type BotSidebarWorkerPaging = { count: number; olderHost: boolean }

export function botSidebarWorkerPagingLabel(
  t: BotChatTranslate,
  paging: BotSidebarWorkerPaging
): string {
  if (paging.olderHost) {
    return t('bots.chats.showMoreWorkers', 'Show {{count}} more workers', {
      count: paging.count,
      defaultValue_one: 'Show {{count}} more worker'
    })
  }
  return t('bots.chats.showFinishedWorkers', 'Show {{count}} finished', {
    count: paging.count,
    defaultValue_one: 'Show {{count}} finished'
  })
}

/** Statuses that let a finished worker fold; `active` is only an open terminal, page or chat, but also an
 *  agent long without a report, so callers check that each agent's last one was done. */
export const FINISHED_LINE_STATUSES: ReadonlySet<WorktreeStatus> = new Set([
  'inactive',
  'active',
  'done',
  'interrupted'
])

export type BotSidebarChatView<T> = {
  chat: BotChatTreeChat
  /** It has workspaces under it, so it folds. */
  foldable: boolean
  open: boolean
  trailing: BotSidebarChatTrailing | null
  /** The workspaces shown while open: all but the finished ones not paged in yet. */
  lines: T[]
  paging: BotSidebarWorkerPaging | null
  /** "Show more" steps taken; above 0, "Show fewer" applies. */
  steps: number
}

export type BotSidebarTree<T> = {
  chats: BotSidebarChatView<T>[]
  /** The open workspace when no listed chat has it, or when a folded Home Chat it moved under or a
   *  folded side chat listed only for its live worker (no tab) hides it, so the sidebar still shows
   *  where you are. A worker left out here stays in the Chats tab. */
  stray: T[]
  /** Each workspace's note: handed over, or from a closed chat. */
  notes: ReadonlyMap<string, BotSidebarLineNote>
}

/** Whether a bot's chats and workspaces list under its row. Nothing does while its host is down: no
 *  client keeps a down host's chats, so both apps show only the dimmed row, not one a stale list. */
export function botListsUnderRow(row: { folded: boolean; hostDown: boolean }): boolean {
  return !row.folded && !row.hostDown
}

/** A bot's sidebar chats from the host's read: the listed chats, each with its workspaces. */
export function buildBotSidebarTree<T extends BotSidebarWorkspaceLike>(
  input: {
    /** In `orderBotChats` order. */
    chats: readonly BotChatTreeChat[]
    listedChats?: readonly BotChatTreeChat[]
    /** The bot's workspaces in the list's order, hidden ones already left out. */
    workspaces: readonly T[]
    workspaceChats: Readonly<Record<string, string>>
    workspaceChatsByHost?: Readonly<Record<string, string>>
    /** Execution host where this bot runs, so its own workspaces match its `local` Dispatch keys. */
    botHostId?: string
    /** This client's fold per chat id; undefined stays folded, live or not. */
    foldOf: (chatId: string) => BotChatFold | undefined
    /** "Show more" steps taken per chat id. */
    stepsOf: (chatId: string) => number
    /** The viewer's own live lines; one whose chat is not listed moves under Home Chat. */
    lineLive?: BotLineLive
    workspaceTasks?: BotChatTreeRead['workspaceTasks']
    /** The line and every workspace nested under it; one pinned, kept, live or not finished keeps it. */
    branchOf: (line: T) => readonly (Pick<Worktree, 'id' | 'hostId'> & { isPinned?: boolean })[]
    /** Workspaces whose status needs or tells something, a failure too. */
    keptIds: readonly string[]
  } & ({ activeLineId: string | null } | { activeLine: T | undefined })
): BotSidebarTree<T> {
  const lineLive = input.lineLive ?? EMPTY_LINE_LIVE
  const groups = groupBotWorkspacesByChat(
    input.chats,
    input.workspaces,
    input.workspaceChats,
    lineLive,
    input.workspaceChatsByHost,
    input.botHostId,
    input.listedChats
  )
  const liveIds = botLiveWorkspaceIds(input.chats, lineLive)
  // Lines under Home Chat whose own chat is not listed (closed, or no tab here).
  const listedChats = new Set(groups.map((group) => group.chat.chatId))
  const resolveOriginChat = createWorkspaceOriginChatResolver(
    input.chats,
    input.workspaces,
    input.workspaceChats,
    input.workspaceChatsByHost,
    input.botHostId
  )
  const moved = (line: T): boolean => {
    const chatId = resolveOriginChat(line)
    return chatId !== undefined && !listedChats.has(chatId)
  }
  const isActiveLine =
    'activeLine' in input
      ? (line: T) => line === input.activeLine
      : (line: T) => line.id === input.activeLineId
  const taskOf = botWorkerTasks(input.workspaceTasks, input.botHostId ?? LOCAL_EXECUTION_HOST_ID)
  // An older host doesn't say who finished: the last few that don't run stay, as they always did.
  const tasks = Object.values(input.workspaceTasks ?? {})
  const olderHost =
    !input.workspaceTasks ||
    (tasks.length > 0 && tasks.every((task) => task.finished === undefined))
  const isFinished = (line: T): boolean =>
    !isActiveLine(line) &&
    input
      .branchOf(line)
      .every(
        (row) =>
          !row.isPinned &&
          !input.keptIds.includes(row.id) &&
          !liveIds.has(row.id) &&
          (olderHost || taskOf(row)?.finished)
      )
  const chats = groups.map(({ chat, workspaces }): BotSidebarChatView<T> => {
    const foldable = workspaces.length > 0
    const open = foldable && input.foldOf(chat.chatId) === 'open'
    const finished = workspaces.filter(isFinished)
    const shownAt = (step: number) =>
      shownRowCount(
        finished.length,
        (olderHost ? CHAT_TREE_CAPS.finishedShown : 0) + step * CHAT_TREE_CAPS.step,
        olderHost || step > 0 ? 2 : 1
      )
    const asked = input.stepsOf(chat.chatId)
    const steps = shownAt(asked) > shownAt(0) ? asked : 0
    const folded = new Set(finished.slice(shownAt(steps)))
    return {
      chat,
      foldable,
      open,
      trailing: chatTrailing(
        chat,
        foldable && !open,
        movedCounts(chat, workspaces.filter(moved), lineLive)
      ),
      lines: workspaces.filter((line) => !folded.has(line)),
      paging: folded.size === 0 ? null : { count: shownAt(steps + 1) - shownAt(steps), olderHost },
      steps
    }
  })
  const listed = new Set(groups.flatMap((group) => group.workspaces.map((line) => line.id)))
  const homeOpen = chats.some((view) => view.chat.origin === 'home' && view.open)
  const foldedWithoutTab = chats.filter(
    ({ chat, open }) => chat.origin === 'side' && chat.tab === false && !open
  )
  const notes = botSidebarLineNotes(input.chats)
  for (const line of input.workspaces) {
    if (listed.has(line.id) && moved(line) && !notes.has(line.id)) {
      notes.set(line.id, 'from-closed-chat')
    }
  }
  return {
    chats,
    stray: input.workspaces.filter(
      (line) =>
        isActiveLine(line) &&
        (!listed.has(line.id) ||
          (moved(line) && !homeOpen) ||
          foldedWithoutTab.some((view) => view.lines.includes(line)))
    ),
    notes
  }
}

/** A chat's moved lines as its folded line counts them: waiting on the owner, else running; an idle one
 *  and one a worker the chat already counts runs in are not counted. */
function movedCounts(
  chat: BotChatTreeChat,
  lines: readonly { id: string }[],
  lineLive: BotLineLive
): ChatFoldCounts {
  if (lines.length === 0) {
    return { waiting: 0, running: 0 }
  }
  const counted = new Set(
    chat.running
      .filter((worker) => worker.state === 'needs-you' || botChatTreeWorkerIsWorking(worker))
      .map((worker) => worker.worktreeId)
  )
  const own = lines.filter((line) => lineLive.has(line.id) && !counted.has(line.id))
  const waiting = own.filter((line) => lineLive.get(line.id) === 0).length
  return { waiting, running: own.length - waiting }
}

/** Folded: what runs or waits (its moved lines' too), else when it last moved. A replying chat's spinner says enough. */
function chatTrailing(
  chat: BotChatTreeChat,
  folded: boolean,
  moved: ChatFoldCounts
): BotSidebarChatTrailing | null {
  const time = chat.lastActiveAt > 0 ? ({ kind: 'time', at: chat.lastActiveAt } as const) : null
  if (folded) {
    const own = chatFoldCounts(chat) ?? { waiting: 0, running: 0 }
    const counts = { waiting: own.waiting + moved.waiting, running: own.running + moved.running }
    return counts.waiting > 0 || counts.running > 0 ? { kind: 'summary', counts } : time
  }
  return chat.live === 'replying' ? null : time
}
