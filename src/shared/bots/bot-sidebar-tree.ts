// A bot's chats in the left list with the workspaces their workers made: one model the desktop sidebar
// and the phone's host list both draw, so order, folds, paging and trailing text never diverge.
import { visibleWithOverflow } from '../list-overflow'
import {
  CHAT_TREE_CAPS,
  chatFoldCounts,
  chatTreeStops,
  NO_CHAT_TREE_STOPS,
  type BotChatFold,
  type ChatTreeStops,
  type StoppedWorkspaces,
  type BotChatTranslate,
  type BotChatTreeChat,
  type ChatFoldCounts
} from './bot-chat-tree'
import {
  botLiveWorkspaceIds,
  botSidebarLineNotes,
  groupBotWorkspacesByChat,
  chatLinesLimit,
  type BotSidebarLineNote
} from './bot-sidebar-chat-groups'

/** What a chat row's right edge says: a folded chat's live counts, else its time; nothing while it replies. */
export type BotSidebarChatTrailing =
  | { kind: 'summary'; counts: ChatFoldCounts }
  | { kind: 'time'; at: number }

/** A chat's "Show more" for its workers: how many lines its next step adds. */
export type BotSidebarWorkerPaging = { count: number }

export function botSidebarWorkerPagingLabel(
  t: BotChatTranslate,
  paging: BotSidebarWorkerPaging
): string {
  return t('bots.chats.showMoreWorkers', 'Show {{count}} more workers', {
    count: paging.count,
    defaultValue_one: 'Show {{count}} more worker'
  })
}

export type BotSidebarChatView<T> = {
  chat: BotChatTreeChat
  /** It has workspaces under it, so it folds. */
  foldable: boolean
  open: boolean
  trailing: BotSidebarChatTrailing | null
  /** The workspaces shown while open: live first, then the paged rest; the open one always stays. */
  lines: T[]
  paging: BotSidebarWorkerPaging | null
  /** "Show more" steps taken; above 0, "Show fewer" applies. */
  steps: number
}

export type BotSidebarTree<T> = {
  chats: BotSidebarChatView<T>[]
  /** The open workspace when no listed chat has it, so the sidebar still shows where you are. A worker
   *  lists only under a listed chat; the rest stay in the Chats tab. */
  stray: T[]
  /** Each workspace's note: handed over, or from a closed chat. */
  notes: ReadonlyMap<string, BotSidebarLineNote>
}

/** Whether a bot's chats and workspaces list under its row. Nothing does while its host is down: no
 *  client keeps a down host's chats, so both apps show only the dimmed row, not one a stale list. */
export function botListsUnderRow(row: { folded: boolean; hostDown: boolean }): boolean {
  return !row.folded && !row.hostDown
}

/** A bot's sidebar chats from the host's read: the chats with an open tab, each with its workspaces. */
export function buildBotSidebarTree<T extends { id: string }>(
  input: {
    /** In `orderBotChats` order. */
    chats: readonly BotChatTreeChat[]
    /** The bot's workspaces in the list's order, hidden ones already left out. */
    workspaces: readonly T[]
    workspaceChats: Readonly<Record<string, string>>
    /** This client's fold per chat id; undefined stays folded, live or not. */
    foldOf: (chatId: string) => BotChatFold | undefined
    /** "Show more" steps taken per chat id. */
    stepsOf: (chatId: string) => number
    /** Workspaces stopped on their usage limit, so a folded chat counts them as its open row does. */
    stoppedWorkspaces?: StoppedWorkspaces
  } & ({ activeLineId: string | null } | { activeLine: T | undefined })
): BotSidebarTree<T> {
  const groups = groupBotWorkspacesByChat(input.chats, input.workspaces, input.workspaceChats)
  const liveIds = botLiveWorkspaceIds(input.chats)
  const isActiveLine =
    'activeLine' in input
      ? (line: T) => line === input.activeLine
      : (line: T) => line.id === input.activeLineId
  const stops = input.stoppedWorkspaces
    ? chatTreeStops(input, input.stoppedWorkspaces)
    : NO_CHAT_TREE_STOPS
  const chats = groups.map(({ chat, workspaces }): BotSidebarChatView<T> => {
    const foldable = workspaces.length > 0
    const open = foldable && input.foldOf(chat.chatId) === 'open'
    const steps = input.stepsOf(chat.chatId)
    const limit = chatLinesLimit(workspaces, liveIds, steps)
    const page = visibleWithOverflow(workspaces, limit, isActiveLine)
    return {
      chat,
      foldable,
      open,
      trailing: chatTrailing(chat, foldable, open, stops),
      lines: page.visible,
      paging:
        page.hiddenCount === 0
          ? null
          : { count: nextStepCount(workspaces, limit, page.visible.length, isActiveLine) },
      steps
    }
  })
  const listed = new Set(groups.flatMap((group) => group.workspaces.map((line) => line.id)))
  return {
    chats,
    stray: input.workspaces.filter((line) => isActiveLine(line) && !listed.has(line.id)),
    notes: botSidebarLineNotes(input.chats)
  }
}

/** The lines a chat's next step adds: the open line kept past the cap already shows, and a step that
 *  would leave one line hidden shows it too. */
function nextStepCount<T>(
  lines: readonly T[],
  limit: number,
  shown: number,
  isActiveLine: (line: T) => boolean
): number {
  const nextLimit = limit + CHAT_TREE_CAPS.step
  const keptPastNext = shown > limit && lines.findIndex(isActiveLine) >= nextLimit
  const next = Math.min(lines.length, nextLimit) + (keptPastNext ? 1 : 0)
  return (next >= lines.length - 1 ? lines.length : next) - shown
}

/** Folded: what waits, is stopped or runs, else when it last moved; so too a row with no workspace
 *  of its own that holds a stop (a handed-over worker in another chat's workspace). A replying
 *  chat's spinner says enough. */
function chatTrailing(
  chat: BotChatTreeChat,
  foldable: boolean,
  open: boolean,
  stops: ChatTreeStops
): BotSidebarChatTrailing | null {
  const time = chat.lastActiveAt > 0 ? ({ kind: 'time', at: chat.lastActiveAt } as const) : null
  const counts = open ? null : chatFoldCounts(chat, stops)
  // A row with no workspace of its own keeps its time unless it holds a stop.
  if (counts && (foldable || counts.stopped > 0)) {
    return { kind: 'summary', counts }
  }
  if (foldable && !open) {
    return time
  }
  return chat.live === 'replying' ? null : time
}
