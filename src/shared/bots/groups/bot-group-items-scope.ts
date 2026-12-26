import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { BotActivity } from '../work/bot-activity-model'
import type { BotChatTreeChat } from '../chat-tree/bot-chat-tree'
import { findBotGroupRoomOfSession, type BotGroup } from './bot-group'
import type { BotGroupCountedSessions } from './bot-group-status'
import type { BotItem } from '../items/bot-items'
import { botActivityRowWaitsOnOwner } from '../needs-you/bot-now'
import { scopeBotActivityForStatus, type BotOthersWorkScope } from '../sharing/bot-others-work'
import { CONNECTOR_SOURCE_NAMES } from '../../connectors/external-conversation-link'

export type BotGroupItemsScope = 'group' | 'all'
const NO_GROUP_CHAT_IDS: readonly string[] = []

/** Chat session IDs to read for a group member in `scope`:
 *  - `'all'`: `null` (unscoped — all chats on that member's host).
 *  - `'group'` on the group's host: the group's room, thread, and former session IDs.
 *  - `'group'` on a paired host: `[]` — paired members have no dedicated group session on their
 *    host, so returning `[]` keeps unrelated Home Chat items and counts out of group scope instead
 *    of falling back to an unscoped read. */
export function botGroupMemberChatIds(
  scope: BotGroupItemsScope,
  groupHostId: ExecutionHostId,
  memberHostId: ExecutionHostId,
  groupChatIds: readonly string[]
): readonly string[] | null {
  if (scope !== 'group') {
    return null
  }
  return memberHostId === groupHostId ? groupChatIds : NO_GROUP_CHAT_IDS
}

export type BotGroupSourceLabels = { home: string; chatFallback: string; botSettings: string }
type ScopedItem = Pick<BotItem, 'chat' | 'madeBy'>
export type BotChatLookup = {
  homeChatId: string | null
  itemOf: (dispatchId: string) => ScopedItem | null
  workerChatOf?: (workerKey: string) => string | null
}
export type BotScopeRow =
  | {
      kind: 'worker'
      key: string
      dispatchId?: string | null
      origin: { kind: string; label?: string }
    }
  | { kind: 'run'; sessionId: string | null; automationName?: string }
  | { kind: 'thread'; sessionId: string | null; source: keyof typeof CONNECTOR_SOURCE_NAMES }
export type BotScopeNeed =
  | { kind: 'chat' }
  | { kind: 'side-chat'; sessionId: string }
  | { kind: 'session'; row: BotScopeRow }
  | { kind: 'connector' | 'access' | 'paired-ask' }
type ChatRef = Pick<BotChatTreeChat, 'chatId' | 'origin' | 'title'>

export const botWorkerChatMap = (chats: readonly BotChatTreeChat[]) =>
  new Map(chats.flatMap((c) => c.running.map((w) => [w.key, c] as const)))

export const botActivityRowChat = (r: BotScopeRow, l: BotChatLookup): string | null => {
  if (r.kind !== 'worker') {
    return r.sessionId
  }
  const i = r.dispatchId ? l.itemOf(r.dispatchId) : null
  const c = i ? (i.chat.kind === 'home' && i.madeBy ? i.madeBy.chatId : i.chat.id) : null
  return c ?? l.workerChatOf?.(r.key) ?? (r.origin.kind === 'chat' ? l.homeChatId : null)
}

export const botNeedChat = (n: BotScopeNeed, l: BotChatLookup): string | null =>
  n.kind === 'chat'
    ? l.homeChatId
    : n.kind === 'side-chat'
      ? n.sessionId
      : n.kind === 'session'
        ? botActivityRowChat(n.row, l)
        : null

/** The sessions whose own turns these asks and rows are, a worker's being no chat's turn.
 *  One string, so the same sessions compare equal. */
function countedSessionsKey(counted: readonly (BotScopeNeed | BotScopeRow)[]): string {
  return counted
    .flatMap((entry) => {
      const turn = entry.kind === 'session' ? entry.row : entry
      return 'sessionId' in turn && turn.sessionId ? [turn.sessionId] : []
    })
    .join('\n')
}

/** What of a member's own work the header counts in the chats `matches` takes, with the sessions each
 *  count includes, one per line (ids hold no line breaks). */
export function botScopedOwnWork(member: {
  ownNeeds: readonly BotScopeNeed[]
  activity: Pick<BotActivity, 'workers' | 'inProgress'>
  others: BotOthersWorkScope
  hostId: ExecutionHostId
  lookup: BotChatLookup
  matches: (chatId: string | null) => boolean
}): { asks: number; working: number; countedNeeds: string; countedWorking: string } {
  const { lookup, matches } = member
  const activity = scopeBotActivityForStatus(member.activity, member.others, member.hostId)
  const needs = member.ownNeeds.filter((need) => matches(botNeedChat(need, lookup)))
  const working = [...activity.workers, ...activity.inProgress].filter(
    (row) => !botActivityRowWaitsOnOwner(row.dot) && matches(botActivityRowChat(row, lookup))
  )
  return {
    asks: needs.length,
    working: working.length,
    countedNeeds: countedSessionsKey(needs),
    countedWorking: countedSessionsKey(working)
  }
}

/** The sessions every member's counts include. */
export const botGroupCountedSessions = (
  members: readonly Pick<ReturnType<typeof botScopedOwnWork>, 'countedNeeds' | 'countedWorking'>[]
): BotGroupCountedSessions => ({
  needsYou: new Set(members.flatMap((member) => member.countedNeeds.split('\n'))),
  working: new Set(members.flatMap((member) => member.countedWorking.split('\n')))
})

const groupName = (gs: readonly BotGroup[], id: string) =>
  findBotGroupRoomOfSession(gs, id)?.group.name ?? null

export const botGroupItemInGroup = (i: ScopedItem, ids: ReadonlySet<string>): boolean =>
  ids.has(i.chat.id) || (i.chat.kind === 'home' && i.madeBy != null && ids.has(i.madeBy.chatId))

export const botGroupItemSource = (
  i: ScopedItem,
  gs: readonly BotGroup[],
  lb: BotGroupSourceLabels
) =>
  i.chat.kind === 'home'
    ? ((i.madeBy ? groupName(gs, i.madeBy.chatId) : null) ?? lb.home)
    : (groupName(gs, i.chat.id) ?? (i.chat.title || lb.chatFallback))

export const botGroupChatSource = (
  chatId: string | null,
  chat: ChatRef | null,
  gs: readonly BotGroup[],
  homeId: string | null,
  lb: BotGroupSourceLabels
): string | null =>
  chat
    ? chat.origin === 'home'
      ? lb.home
      : (groupName(gs, chat.chatId) ?? (chat.title || null))
    : chatId
      ? (groupName(gs, chatId) ?? (chatId === homeId ? lb.home : null))
      : null

export function botGroupNeedSource(
  need: BotScopeNeed,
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
        ? (botGroupChatSource(need.sessionId, chat, gs, null, lb) ?? lb.chatFallback)
        : lb.botSettings
  }
  const { row } = need
  if (row.kind !== 'worker') {
    return row.kind === 'run'
      ? row.automationName || lb.botSettings
      : CONNECTOR_SOURCE_NAMES[row.source]
  }
  const item = row.dispatchId ? itemOf(row.dispatchId) : null
  return (
    (item
      ? botGroupItemSource(item, gs, lb)
      : botGroupChatSource(chatId, chat, gs, bot.chatSessionId ?? null, lb)) ??
    (row.origin.kind === 'chat'
      ? lb.home
      : row.origin.kind === 'session'
        ? row.origin.label || null
        : null)
  )
}
