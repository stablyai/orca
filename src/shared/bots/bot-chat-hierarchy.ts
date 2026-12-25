// Parent-child hierarchy helpers for a bot's chats: cycle checks, safe degradation for missing or
// deleted parents, candidate parent filtering, and sidebar tree grouping with folded state rollup.
import {
  chatRunningCount,
  chatWaitingCount,
  type BotChatFold,
  type BotChatTreeChat
} from './bot-chat-tree'
import { OWNER_UNMADE_HOME_ID } from './bot-chat-tree-homes'
import { botHomePlaceholderAccount } from './bot-home-of'
import type { BotSidebarChatView } from './bot-sidebar-tree'

/** Walks `parents` from `startChatId` and returns true if `targetChatId` is reached or a loop exists. */
export function wouldCreateBotChatParentCycle(
  chatId: string,
  parentChatId: string,
  parents: ReadonlyMap<string, string>
): boolean {
  if (chatId === parentChatId) {
    return true
  }
  const visited = new Set<string>([chatId])
  let current: string | undefined = parentChatId
  while (current !== undefined) {
    if (visited.has(current)) {
      return true
    }
    visited.add(current)
    current = parents.get(current)
  }
  return false
}

/** Keeps only valid parent links among `knownChatIds`: drops self-links, unknown/deleted parents,
 *  and any link participating in a cycle so orphaned or cyclic chats degrade safely to top level. */
export function sanitizeBotChatParents(
  knownChatIds: ReadonlySet<string>,
  rawParents: ReadonlyMap<string, string>
): Map<string, string> {
  const valid = new Map<string, string>()
  for (const [chatId, parentChatId] of rawParents) {
    if (!knownChatIds.has(chatId) || !knownChatIds.has(parentChatId) || chatId === parentChatId) {
      continue
    }
    // Check cycle against raw links constrained to known chats.
    const visited = new Set<string>([chatId])
    let current: string | undefined = parentChatId
    let cyclic = false
    while (current !== undefined && knownChatIds.has(current)) {
      if (visited.has(current)) {
        cyclic = true
        break
      }
      visited.add(current)
      current = rawParents.get(current)
    }
    if (!cyclic) {
      valid.set(chatId, parentChatId)
    }
  }
  return valid
}

/** Every descendant chat id of `chatId` across `chats` (cycle-safe). */
export function botChatDescendantIds(
  chatId: string,
  chats: readonly Pick<BotChatTreeChat, 'chatId' | 'parentChatId'>[]
): Set<string> {
  const childrenByParent = new Map<string, string[]>()
  for (const chat of chats) {
    if (chat.parentChatId && chat.parentChatId !== chat.chatId) {
      const list = childrenByParent.get(chat.parentChatId)
      if (list) {
        list.push(chat.chatId)
      } else {
        childrenByParent.set(chat.parentChatId, [chat.chatId])
      }
    }
  }
  const descendants = new Set<string>()
  const queue = [...(childrenByParent.get(chatId) ?? [])]
  for (let current = queue.pop(); current !== undefined; current = queue.pop()) {
    if (current === chatId || descendants.has(current)) {
      continue
    }
    descendants.add(current)
    const next = childrenByParent.get(current)
    if (next) {
      queue.push(...next)
    }
  }
  return descendants
}

/** Whether `chat` can be nested under another chat: Home Chats and terminal-only runs stay top-level. */
export function botChatCanHaveParent(
  chat: Pick<BotChatTreeChat, 'origin' | 'homeOf' | 'run' | 'closed'>
): boolean {
  return !chat.run && !(chat.origin === 'home' && !chat.closed) && chat.homeOf === undefined
}

/** Whether `chat` can host a new sub-chat: open, non-run chats with a real session id
 *  (including Home Chat and existing sub-chats, excluding unmade Home placeholders). */
export function botChatCanHaveSubchat(
  chat: Pick<BotChatTreeChat, 'chatId' | 'closed' | 'run'>
): boolean {
  return (
    !chat.closed &&
    !chat.run &&
    chat.chatId !== '' &&
    chat.chatId !== OWNER_UNMADE_HOME_ID &&
    botHomePlaceholderAccount(chat.chatId) === null
  )
}

/** Valid parent candidates for `chat` within the same bot: open, non-run chats that aren't `chat`,
 *  its current parent, or any of its descendants. */
export function botChatParentCandidates(
  chat: BotChatTreeChat,
  chats: readonly BotChatTreeChat[]
): BotChatTreeChat[] {
  if (!botChatCanHaveParent(chat)) {
    return []
  }
  const descendants = botChatDescendantIds(chat.chatId, chats)
  return chats.filter(
    (candidate) =>
      !candidate.closed &&
      !candidate.run &&
      candidate.chatId !== '' &&
      candidate.chatId !== chat.chatId &&
      candidate.chatId !== chat.parentChatId &&
      !descendants.has(candidate.chatId)
  )
}

export type BotSidebarChatHierarchyNode<T> = {
  view: BotSidebarChatView<T>
  children: BotSidebarChatHierarchyNode<T>[]
  /** Total nested descendant chats (direct and deeper). */
  descendantCount: number
  /** True when any descendant chat is unread or unseen. */
  descendantUnread: boolean
  /** Count of descendant chats or their workers waiting on the owner. */
  descendantWaiting: number
  /** Count of descendant chats replying or running workers. */
  descendantRunning: number
  /** Latest activity timestamp across this chat and all descendants. */
  subtreeLastActiveAt: number
}

/** Groups flat sidebar chat views into a cycle-safe parent-child forest while preserving relative
 *  order among top-level chats and among siblings under each parent. Chats whose parent is absent
 *  from `views` (deleted, closed, or unshown) degrade safely to top-level nodes. */
export function groupSidebarBotChatsByHierarchy<T>(
  views: readonly BotSidebarChatView<T>[]
): BotSidebarChatHierarchyNode<T>[] {
  const knownIds = new Set(views.map((view) => view.chat.chatId))
  const rawParents = new Map<string, string>()
  for (const view of views) {
    if (view.chat.parentChatId) {
      rawParents.set(view.chat.chatId, view.chat.parentChatId)
    }
  }
  const validParents = sanitizeBotChatParents(knownIds, rawParents)
  const childrenByParent = new Map<string, BotSidebarChatView<T>[]>()
  const roots: BotSidebarChatView<T>[] = []
  for (const view of views) {
    const parentId = validParents.get(view.chat.chatId)
    if (parentId !== undefined) {
      const siblings = childrenByParent.get(parentId)
      if (siblings) {
        siblings.push(view)
      } else {
        childrenByParent.set(parentId, [view])
      }
    } else {
      roots.push(view)
    }
  }
  const buildNode = (view: BotSidebarChatView<T>): BotSidebarChatHierarchyNode<T> => {
    const childViews = childrenByParent.get(view.chat.chatId) ?? []
    const children = childViews.map(buildNode)
    let descendantCount = 0
    let descendantUnread = false
    let descendantWaiting = 0
    let descendantRunning = 0
    let subtreeLastActiveAt = view.chat.lastActiveAt
    for (const child of children) {
      const c = child.view.chat
      descendantCount += 1 + child.descendantCount
      if (c.unread || c.unseen || child.descendantUnread) {
        descendantUnread = true
      }
      descendantWaiting +=
        (c.live === 'needs-you' ? 1 : 0) + chatWaitingCount(c) + child.descendantWaiting
      descendantRunning +=
        (c.live === 'replying' ? 1 : 0) + chatRunningCount(c) + child.descendantRunning
      if (child.subtreeLastActiveAt > subtreeLastActiveAt) {
        subtreeLastActiveAt = child.subtreeLastActiveAt
      }
    }
    return {
      view,
      children,
      descendantCount,
      descendantUnread,
      descendantWaiting,
      descendantRunning,
      subtreeLastActiveAt
    }
  }
  return roots.map(buildNode)
}

/** Whether a sidebar chat node is expanded: a parent with child chats defaults to open until
 *  explicitly folded, while a leaf chat with only workers keeps the default folded behavior. */
export function isSidebarChatNodeOpen<T>(
  node: BotSidebarChatHierarchyNode<T>,
  fold: BotChatFold | undefined
): boolean {
  if (node.children.length > 0) {
    return fold !== 'folded'
  }
  return node.view.open
}
