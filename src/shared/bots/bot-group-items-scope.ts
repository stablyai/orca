import type { BotSessionActivityRow } from './bot-activity-model'
import type { BotChatTreeChat } from './bot-chat-tree'
import { findBotGroupRoomOfSession, type BotGroup } from './bot-group'
import type { BotItem } from './bot-items'
import type { BotNeed } from './bot-now'
import { CONNECTOR_SOURCE_NAMES } from '../connectors/external-conversation-link'

export type BotGroupItemsScope = 'group' | 'all'
export type BotGroupSourceLabels = { home: string; chatFallback: string; botSettings: string }
export type BotChatLookup = {
  homeChatId: string | null
  itemOf: (dispatchId: string) => Pick<BotItem, 'chat'> | null
  workerChatOf?: (workerKey: string) => string | null
}
type ChatRef = Pick<BotChatTreeChat, 'chatId' | 'origin' | 'title'>

export const botWorkerChatMap = (chats: readonly BotChatTreeChat[]) =>
  new Map(chats.flatMap((c) => c.running.map((w) => [w.key, c] as const)))

export const botActivityRowChat = (r: BotSessionActivityRow, l: BotChatLookup): string | null =>
  r.kind !== 'worker'
    ? r.sessionId
    : ((r.dispatchId ? l.itemOf(r.dispatchId)?.chat.id : null) ??
      l.workerChatOf?.(r.key) ??
      (r.origin.kind === 'chat' ? l.homeChatId : null))

export const botNeedChat = (n: BotNeed<unknown, unknown>, l: BotChatLookup): string | null =>
  n.kind === 'chat'
    ? l.homeChatId
    : n.kind === 'side-chat'
      ? n.sessionId
      : n.kind === 'session'
        ? botActivityRowChat(n.row, l)
        : null

const groupName = (gs: readonly BotGroup[], id: string) =>
  findBotGroupRoomOfSession(gs, id)?.group.name ?? null

export const botGroupItemSource = (
  item: Pick<BotItem, 'chat'>,
  gs: readonly BotGroup[],
  lb: BotGroupSourceLabels
): string =>
  item.chat.kind === 'home'
    ? lb.home
    : (groupName(gs, item.chat.id) ?? (item.chat.title || lb.chatFallback))

export const botGroupChatSource = (
  chatId: string | null,
  chat: ChatRef | null,
  gs: readonly BotGroup[],
  homeChatId: string | null,
  lb: BotGroupSourceLabels
): string | null =>
  chat
    ? chat.origin === 'home'
      ? lb.home
      : (groupName(gs, chat.chatId) ?? (chat.title || null))
    : chatId
      ? (groupName(gs, chatId) ?? (chatId === homeChatId ? lb.home : null))
      : null

export function botGroupNeedSource(
  need: BotNeed<unknown, unknown>,
  bot: { hostId: string; chatSessionId?: string | null },
  ctx: {
    groupHostId: string
    groupIds: ReadonlySet<string>
    hostGroups: readonly BotGroup[]
    labels: BotGroupSourceLabels
  },
  { chatId, chat }: { chatId: string | null; chat: ChatRef | null },
  itemOf: BotChatLookup['itemOf']
): string | null {
  const { groupHostId, groupIds, hostGroups: gs, labels: lb } = ctx
  if (bot.hostId === groupHostId && chatId !== null && groupIds.has(chatId)) {
    return null
  }
  if (need.kind !== 'session') {
    return need.kind === 'chat'
      ? lb.home
      : need.kind === 'side-chat'
        ? groupName(gs, need.sessionId)
        : lb.botSettings
  }
  const { row } = need
  if (row.kind !== 'worker') {
    return row.kind === 'run'
      ? row.automationName || lb.botSettings
      : CONNECTOR_SOURCE_NAMES[row.source]
  }
  const item = row.dispatchId ? itemOf(row.dispatchId) : null
  const known = item
    ? botGroupItemSource(item, gs, lb)
    : botGroupChatSource(chatId, chat, gs, bot.chatSessionId ?? null, lb)
  if (known) {
    return known
  }
  const o = row.origin
  return o.kind === 'chat'
    ? lb.home
    : o.kind === 'automation'
      ? o.name || lb.botSettings
      : o.kind === 'session'
        ? o.label || null
        : CONNECTOR_SOURCE_NAMES[o.source]
}
