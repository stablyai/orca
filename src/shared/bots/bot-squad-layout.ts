// Arranges bots, group chats, and Squads into a single flat virtualizer-ready row list.
import {
  botPreviewSignal,
  botPreviewSignalPriority,
  type BotPreviewFacts,
  type BotPreviewSignal
} from './bot-collapsed-preview'
import { sortBotsBySidebarOrder } from './bot-homes'
import type { BotSidebarEntry } from './bot-sidebar-entries'
import {
  arrangeBotSidebarEntries,
  botSidebarEntryRecency,
  type BotSidebarEntryActivity,
  type BotSidebarView
} from './bot-sidebar-view'
import { botSquadEntryId, type BotSquad } from './bot-squads'

export type BotSquadSummary = {
  memberCount: number
  workingCount: number
  attentionCount: number
  unreadCount: number
}

export type BotSidebarSquadDisplayRow<B, G, W> =
  | {
      kind: 'bot'
      id: string
      bot: B
      home: W
      squadId: string | null
      depth: 0 | 1
    }
  | {
      kind: 'group'
      id: string
      group: G
      home: W
      squadId: string | null
      depth: 0 | 1
    }
  | {
      kind: 'squad'
      id: string
      squad: BotSquad
      folded: boolean
      members: Extract<BotSidebarEntry<B, G, W>, { kind: 'bot' }>[]
      linkedGroup: Extract<BotSidebarEntry<B, G, W>, { kind: 'group' }> | null
      summary: BotSquadSummary
      depth: 0
    }

type SquadAwareBot = { name: string; paused: boolean; sidebarOrder?: unknown; createdAt?: unknown }
type SquadAwareGroup = { name: string; sidebarOrder?: unknown; createdAt?: unknown }

type TopLevelBucket<B extends SquadAwareBot, G extends SquadAwareGroup, W> =
  | {
      kind: 'standalone'
      entry: BotSidebarEntry<B, G, W>
      name: string
      sidebarOrder?: unknown
      createdAt?: unknown
      signal: BotPreviewSignal
      activityAt: number
    }
  | {
      kind: 'squad'
      squad: BotSquad
      folded: boolean
      members: Extract<BotSidebarEntry<B, G, W>, { kind: 'bot' }>[]
      linkedGroup: Extract<BotSidebarEntry<B, G, W>, { kind: 'group' }> | null
      summary: BotSquadSummary
      name: string
      sidebarOrder?: unknown
      createdAt?: unknown
      signal: BotPreviewSignal
      activityAt: number
    }

function summarizeSquadMembers<B, G, W>(
  members: readonly Extract<BotSidebarEntry<B, G, W>, { kind: 'bot' }>[],
  factsOf?: (entry: BotSidebarEntry<B, G, W>) => BotPreviewFacts | null
): BotSquadSummary {
  if (!factsOf) {
    return { memberCount: members.length, workingCount: 0, attentionCount: 0, unreadCount: 0 }
  }
  let workingCount = 0
  let attentionCount = 0
  let unreadCount = 0
  for (const member of members) {
    const facts = factsOf(member)
    if (!facts) {
      continue
    }
    if (botPreviewSignal(facts) === 'attention') {
      attentionCount += 1
    }
    if (facts.unread) {
      unreadCount += 1
    }
    if (facts.status === 'working' || facts.status === 'monitoring') {
      workingCount += 1
    }
  }
  return { memberCount: members.length, workingCount, attentionCount, unreadCount }
}

/**
 * Arranges bots, group chats, and squads into one virtualizer-ready flat row list.
 * Bots in a squad appear only under that squad (never duplicated at top level); standalone bots
 * and unlinked group chats stay at top level.
 */
export function buildBotSidebarSquadRows<
  B extends SquadAwareBot,
  G extends SquadAwareGroup,
  W
>(input: {
  entries: readonly BotSidebarEntry<B, G, W>[]
  squads: readonly BotSquad[]
  view: BotSidebarView
  activityOf: (entry: BotSidebarEntry<B, G, W>) => BotSidebarEntryActivity
  factsOf?: (entry: BotSidebarEntry<B, G, W>) => BotPreviewFacts | null
  isFolded: (squadId: string) => boolean
  /** When true, omits squads that have zero visible members and no linked group. */
  hideEmptySquads?: boolean
}): BotSidebarSquadDisplayRow<B, G, W>[] {
  const { entries, squads, view, activityOf, factsOf, isFolded, hideEmptySquads = false } = input

  if (squads.length === 0) {
    return arrangeBotSidebarEntries(entries, view, activityOf).map((entry) =>
      entry.kind === 'bot'
        ? { ...entry, squadId: null, depth: 0 as const }
        : { ...entry, squadId: null, depth: 0 as const }
    )
  }

  const visibleEntries = entries.filter(
    (entry) =>
      entry.kind !== 'bot' ||
      ((!view.hidePausedBots || !entry.bot.paused) &&
        (!view.hideSleepingBots || !activityOf(entry).asleep))
  )

  const botByKey = new Map<string, Extract<BotSidebarEntry<B, G, W>, { kind: 'bot' }>>()
  const groupByKey = new Map<string, Extract<BotSidebarEntry<B, G, W>, { kind: 'group' }>>()
  for (const entry of visibleEntries) {
    if (entry.kind === 'bot') {
      botByKey.set(entry.id, entry)
    } else {
      groupByKey.set(entry.id, entry)
    }
  }

  const assignedBotKeys = new Set<string>()
  const assignedGroupKeys = new Set<string>()
  const buckets: TopLevelBucket<B, G, W>[] = []

  for (const squad of squads) {
    const rawMembers: Extract<BotSidebarEntry<B, G, W>, { kind: 'bot' }>[] = []
    for (const memberKey of squad.memberKeys) {
      const botEntry = botByKey.get(memberKey)
      if (botEntry && !assignedBotKeys.has(memberKey)) {
        assignedBotKeys.add(memberKey)
        rawMembers.push(botEntry)
      }
    }
    const linkedGroup =
      squad.groupKey && !assignedGroupKeys.has(squad.groupKey)
        ? (groupByKey.get(squad.groupKey) ?? null)
        : null
    if (linkedGroup) {
      assignedGroupKeys.add(linkedGroup.id)
    }
    if (hideEmptySquads && rawMembers.length === 0 && !linkedGroup) {
      continue
    }

    const orderedMembers =
      view.sortBy === 'manual' ? rawMembers : arrangeBotSidebarEntries(rawMembers, view, activityOf)

    let signal: BotPreviewSignal = null
    let activityAt = squad.createdAt
    for (const child of [...(linkedGroup ? [linkedGroup] : []), ...orderedMembers]) {
      const childActivity = activityOf(child)
      if (botPreviewSignalPriority(childActivity.signal) < botPreviewSignalPriority(signal)) {
        signal = childActivity.signal
      }
      const childRecency = botSidebarEntryRecency(child, childActivity.activityAt)
      if (childRecency > activityAt) {
        activityAt = childRecency
      }
    }

    buckets.push({
      kind: 'squad',
      squad,
      folded: isFolded(squad.id),
      members: orderedMembers,
      linkedGroup,
      summary: summarizeSquadMembers(orderedMembers, factsOf),
      name: squad.name,
      sidebarOrder: squad.sidebarOrder,
      createdAt: squad.createdAt,
      signal,
      activityAt
    })
  }

  for (const entry of visibleEntries) {
    if (entry.kind === 'bot' && assignedBotKeys.has(entry.id)) {
      continue
    }
    if (entry.kind === 'group' && assignedGroupKeys.has(entry.id)) {
      continue
    }
    const act = activityOf(entry)
    buckets.push({
      kind: 'standalone',
      entry,
      name: entry.kind === 'bot' ? entry.bot.name : entry.group.name,
      sidebarOrder: entry.kind === 'bot' ? entry.bot.sidebarOrder : entry.group.sidebarOrder,
      createdAt: entry.kind === 'bot' ? entry.bot.createdAt : entry.group.createdAt,
      signal: act.signal,
      activityAt: botSidebarEntryRecency(entry, act.activityAt)
    })
  }

  let orderedBuckets: TopLevelBucket<B, G, W>[]
  if (view.sortBy === 'manual') {
    orderedBuckets = sortBotsBySidebarOrder(buckets)
  } else if (view.sortBy === 'name') {
    const collator = new Intl.Collator(undefined, { sensitivity: 'base' })
    orderedBuckets = buckets
      .map((bucket, index) => ({ bucket, index }))
      .sort(
        (left, right) =>
          collator.compare(left.bucket.name, right.bucket.name) || left.index - right.index
      )
      .map(({ bucket }) => bucket)
  } else {
    orderedBuckets = buckets
      .map((bucket, index) => ({ bucket, index }))
      .sort(
        (left, right) =>
          (view.sortBy === 'smart'
            ? botPreviewSignalPriority(left.bucket.signal) -
              botPreviewSignalPriority(right.bucket.signal)
            : 0) ||
          right.bucket.activityAt - left.bucket.activityAt ||
          left.index - right.index
      )
      .map(({ bucket }) => bucket)
  }

  const rows: BotSidebarSquadDisplayRow<B, G, W>[] = []
  for (const bucket of orderedBuckets) {
    if (bucket.kind === 'standalone') {
      rows.push(
        bucket.entry.kind === 'bot'
          ? { ...bucket.entry, squadId: null, depth: 0 }
          : { ...bucket.entry, squadId: null, depth: 0 }
      )
      continue
    }
    rows.push({
      kind: 'squad',
      id: botSquadEntryId(bucket.squad.id),
      squad: bucket.squad,
      folded: bucket.folded,
      members: bucket.members,
      linkedGroup: bucket.linkedGroup,
      summary: bucket.summary,
      depth: 0
    })
    if (!bucket.folded) {
      if (bucket.linkedGroup) {
        rows.push({ ...bucket.linkedGroup, squadId: bucket.squad.id, depth: 1 })
      }
      for (const member of bucket.members) {
        rows.push({ ...member, squadId: bucket.squad.id, depth: 1 })
      }
    }
  }

  return rows
}
