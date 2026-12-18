import { botPreviewSignal, type BotPreviewFacts } from './bot-collapsed-preview'
import type { BotSidebarEntry } from './bot-sidebar-entries'

type BotEntry<B, G, W> = Extract<BotSidebarEntry<B, G, W>, { kind: 'bot' }>
type GroupEntry<B, G, W> = Extract<BotSidebarEntry<B, G, W>, { kind: 'group' }>

/** A group in the Bots section: one row of stacked faces, its listed members under it while open. */
export type BotSidebarGroupRow<B, G, W> = GroupEntry<B, G, W> & {
  /** Its members that the list shows, in the room's member order. */
  members: BotEntry<B, G, W>[]
  /** Never for a group with no member listed: there is nothing to unfold. */
  open: boolean
}

export type BotSidebarListRow<B, G, W> = BotSidebarGroupRow<B, G, W> | BotEntry<B, G, W>

/**
 * The Bots section's rows: every group in the given order, then the bots in no listed group. A bot
 * in two groups lists under both; only `openGroupId` unfolds.
 * `memberIdsOf` names a group's members by entry id, host-qualified, in the room's member order.
 */
export function getBotSidebarListRows<B, G, W>(
  entries: readonly BotSidebarEntry<B, G, W>[],
  memberIdsOf: (group: G) => readonly string[],
  openGroupId: string | null
): BotSidebarListRow<B, G, W>[] {
  const botsById = new Map<string, BotEntry<B, G, W>>()
  for (const entry of entries) {
    if (entry.kind === 'bot' && !botsById.has(entry.id)) {
      botsById.set(entry.id, entry)
    }
  }
  const grouped = new Set<string>()
  const groupRows: BotSidebarGroupRow<B, G, W>[] = []
  for (const entry of entries) {
    if (entry.kind !== 'group') {
      continue
    }
    const members: BotEntry<B, G, W>[] = []
    for (const id of new Set(memberIdsOf(entry.group))) {
      const bot = botsById.get(id)
      if (bot) {
        members.push(bot)
        grouped.add(id)
      }
    }
    groupRows.push({ ...entry, members, open: members.length > 0 && entry.id === openGroupId })
  }
  const ungrouped = [...botsById.values()].filter((bot) => !grouped.has(bot.id))
  return [...groupRows, ...ungrouped]
}

/** Selection ranges and shortcuts share the first visible occurrence of each host-qualified row. */
export function getVisibleBotSidebarEntries<B, G, W>(
  rows: readonly BotSidebarListRow<B, G, W>[]
): BotSidebarEntry<B, G, W>[] {
  const entries = new Map<string, BotSidebarEntry<B, G, W>>()
  for (const row of rows) {
    if (!entries.has(row.id)) {
      entries.set(row.id, row)
    }
    if (row.kind === 'group' && row.open) {
      for (const member of row.members) {
        if (!entries.has(member.id)) {
          entries.set(member.id, member)
        }
      }
    }
  }
  return [...entries.values()]
}

/** Whether `botId` is listed only inside a folded group, and which group to unfold to show it. */
export function botSidebarGroupToUnfold<B, G, W>(
  rows: readonly BotSidebarListRow<B, G, W>[],
  botId: string
): string | null {
  let first: string | null = null
  for (const row of rows) {
    if (row.kind === 'bot' && row.id === botId) {
      return null
    }
    if (row.kind === 'group' && row.members.some((member) => member.id === botId)) {
      if (row.open) {
        return null
      }
      first ??= row.id
    }
  }
  return first
}

/** What a group's listed members are up to, for its row. */
export type BotGroupMemberSignals = { attention: boolean; working: boolean; unread: boolean }

export function summarizeBotGroupMembers(
  members: readonly BotPreviewFacts[]
): BotGroupMemberSignals {
  return {
    attention: members.some((member) => botPreviewSignal(member) === 'attention'),
    working: members.some(
      (member) => member.status === 'working' || member.status === 'monitoring'
    ),
    unread: members.some((member) => member.unread)
  }
}

export type BotGroupFoldMark = 'permission' | 'working' | 'unread' | null

/**
 * The one mark on a group's fold strip. Folded, its most urgent member: needs you, then working,
 * then unread. Open, the members' rows show their own, so only the room's own work shows here, as
 * a bot row's strip shows the bot's own.
 */
export function botGroupFoldMark(input: {
  open: boolean
  roomWorking: boolean
  members: BotGroupMemberSignals
}): BotGroupFoldMark {
  if (input.open) {
    return input.roomWorking ? 'working' : null
  }
  if (input.members.attention) {
    return 'permission'
  }
  if (input.roomWorking || input.members.working) {
    return 'working'
  }
  return input.members.unread ? 'unread' : null
}
