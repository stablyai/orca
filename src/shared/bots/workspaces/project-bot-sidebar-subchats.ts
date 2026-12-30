import type { BotChatTreeChat } from '../chat-tree/bot-chat-tree'
import { isBotGroupMemberSession } from '../groups/bot-group'

const PROJECT_BOT_SIDEBAR_SUBCHATS = {
  maxIdle: 5,
  windowMs: 48 * 60 * 60 * 1000
} as const

function subChatPriority(chat: Pick<BotChatTreeChat, 'live' | 'unread' | 'unseen'>): number {
  if (chat.live === 'needs-you') {
    return 0
  }
  if (chat.live === 'replying') {
    return 1
  }
  if (chat.unread || chat.unseen) {
    return 2
  }
  return 3
}

/** Selects active/recent non-Home, non-group sub-chats of a Project Bot to surface under its Project header.
 *  Aligned with native `botSidebarListedChats` and `foldBotChatRuns`: closed-tab chats drop out immediately
 *  (unless live, active, or a side chat with an unfinished worker) and consecutive runs of the same automation collapse. */
export function selectProjectBotSidebarSubChats<C extends BotChatTreeChat>(
  chats: readonly C[],
  options: {
    now: number
    activeChatId?: string | null
    windowMs?: number
    maxIdle?: number
  }
): C[] {
  const windowMs = options.windowMs ?? PROJECT_BOT_SIDEBAR_SUBCHATS.windowMs
  const maxIdle = options.maxIdle ?? PROJECT_BOT_SIDEBAR_SUBCHATS.maxIdle
  const isChatActive = (chat: C): boolean =>
    Boolean(
      options.activeChatId !== undefined &&
      options.activeChatId !== null &&
      (chat.chatId === options.activeChatId || chat.liveSessionId === options.activeChatId)
    )

  const candidates: C[] = []
  for (const chat of chats) {
    if (
      chat.origin === 'home' ||
      chat.homeOf !== undefined ||
      chat.closed ||
      isBotGroupMemberSession(chat.chatId)
    ) {
      continue
    }
    const active = isChatActive(chat)
    const hasUnfinishedWorker =
      chat.origin === 'side' &&
      chat.running.some(
        (worker) => worker.dispatchId && !worker.idle && worker.state !== 'unreachable'
      )
    // Closed tabs (including background automation runs without an open tab) leave the sidebar once settled.
    if (chat.tab === false && !active && chat.live === 'idle' && !hasUnfinishedWorker) {
      continue
    }
    candidates.push(chat)
  }

  // Collapse multiple settled runs of the same automation to the newest run (matching Chats tab `foldBotChatRuns`).
  const newestRunByAutomation = new Map<string, C>()
  for (const chat of candidates) {
    const runOf = chat.foldableRunOf
    if (!runOf || chat.live !== 'idle' || isChatActive(chat)) {
      continue
    }
    const current = newestRunByAutomation.get(runOf)
    if (
      !current ||
      chat.lastActiveAt > current.lastActiveAt ||
      (chat.lastActiveAt === current.lastActiveAt && chat.chatId.localeCompare(current.chatId) < 0)
    ) {
      newestRunByAutomation.set(runOf, chat)
    }
  }

  const pinned: C[] = []
  const recentIdle: C[] = []
  for (const chat of candidates) {
    const active = isChatActive(chat)
    if (
      chat.foldableRunOf &&
      chat.live === 'idle' &&
      !active &&
      newestRunByAutomation.get(chat.foldableRunOf) !== chat
    ) {
      continue
    }
    const isPinned = chat.live !== 'idle' || chat.unread || chat.running.length > 0 || active
    if (isPinned) {
      pinned.push(chat)
    } else if (chat.tab === true || options.now - chat.lastActiveAt <= windowMs) {
      recentIdle.push(chat)
    }
  }

  const compare = (a: C, b: C): number =>
    subChatPriority(a) - subChatPriority(b) ||
    b.lastActiveAt - a.lastActiveAt ||
    a.chatId.localeCompare(b.chatId)

  pinned.sort(compare)
  recentIdle.sort(compare)
  return [...pinned, ...recentIdle.slice(0, maxIdle)]
}
