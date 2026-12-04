import type { WorkspaceViewChoice } from '../workspace-view/workspace-view-options'

// Ids and meanings match the projects' Sort by; desktop and phone localize the labels.
export const BOT_SIDEBAR_SORT_CHOICES = [
  { id: 'manual', label: 'Manual', description: 'Drag bots to arrange them. New bots go on top.' },
  {
    id: 'smart',
    label: 'Agent Activity',
    description: 'Bots that need you, then most recent activity.'
  },
  { id: 'recent', label: 'Recent' },
  { id: 'name', label: 'Name' }
] as const satisfies readonly WorkspaceViewChoice<string>[]

export type BotSidebarSortBy = (typeof BOT_SIDEBAR_SORT_CHOICES)[number]['id']

/** The Bots section's "Bot options": how this computer's bots list, on desktop and on a paired phone. */
export type BotSidebarView = {
  sortBy: BotSidebarSortBy
  hidePausedBots: boolean
  /** Bots with nothing running, waiting on the owner, or unread drop off; groups stay. */
  hideSleepingBots: boolean
  /** A bot's worker lines with nothing running drop off, as the projects' Hide sleeping. */
  hideSleepingWorkers: boolean
  /** Pinned bot/group entry keys (`<hostId>/<id>`) that stay above dynamic sort order. */
  pinnedBotIds?: string[]
}

export const DEFAULT_BOT_SIDEBAR_VIEW: BotSidebarView = {
  sortBy: 'manual',
  hidePausedBots: false,
  hideSleepingBots: false,
  hideSleepingWorkers: false
}

function normalizePinnedBotIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const seen = new Set<string>()
  const normalized: string[] = []
  for (const item of value) {
    if (typeof item === 'string' && item.length > 0 && !seen.has(item)) {
      seen.add(item)
      normalized.push(item)
    }
  }
  return normalized.length > 0 ? normalized : undefined
}

/** Toggles a bot or group entry key in the persisted pinned list. */
export function togglePinnedBotId(
  pinnedBotIds: readonly string[] | undefined,
  entryKey: string
): string[] {
  const current = pinnedBotIds ?? []
  return current.includes(entryKey)
    ? current.filter((id) => id !== entryKey)
    : [...current, entryKey]
}

/** Saved or relayed options, any missing or unknown field at its default. */
export function normalizeBotSidebarView(value: unknown): BotSidebarView {
  const saved: Partial<Record<keyof BotSidebarView, unknown>> =
    typeof value === 'object' && value !== null ? value : {}
  const sortBy = BOT_SIDEBAR_SORT_CHOICES.find((choice) => choice.id === saved.sortBy)?.id
  const pinnedBotIds = normalizePinnedBotIds(saved.pinnedBotIds)
  return {
    sortBy: sortBy ?? DEFAULT_BOT_SIDEBAR_VIEW.sortBy,
    hidePausedBots: saved.hidePausedBots === true,
    hideSleepingBots: saved.hideSleepingBots === true,
    hideSleepingWorkers: saved.hideSleepingWorkers === true,
    ...(pinnedBotIds ? { pinnedBotIds } : {})
  }
}

/** How many options differ from the default, for the button's badge. */
export function countActiveBotSidebarFilters(view: BotSidebarView): number {
  return (
    Number(view.hidePausedBots) + Number(view.hideSleepingBots) + Number(view.hideSleepingWorkers)
  )
}

type ArrangedEntry =
  | { kind: 'bot'; bot: { name: string; paused: boolean; createdAt?: unknown } }
  | { kind: 'group'; group: { name: string; createdAt?: unknown } }

export type BotSidebarEntryActivity = {
  /** It or one of its workers waits on the owner. */
  needsYou: boolean
  /** Its newest activity, ms; 0 when never active. */
  activityAt: number
  /** Nothing of it or its workers runs, waits on the owner, or is unread, and none is open. */
  asleep: boolean
}

/** How recent a row is: its newest activity, else when it was made, since a new home has none yet. */
export function botSidebarEntryRecency(entry: ArrangedEntry, activityAt: number): number {
  const createdAt = entry.kind === 'bot' ? entry.bot.createdAt : entry.group.createdAt
  return typeof createdAt === 'number' && createdAt > activityAt ? createdAt : activityAt
}

/** The Bots section's rows as the options list them; entries come in saved (Manual) order, which breaks ties. */
export function arrangeBotSidebarEntries<E extends ArrangedEntry>(
  entries: readonly E[],
  view: BotSidebarView,
  activityOf: (entry: E) => BotSidebarEntryActivity,
  isPinned?: (entry: E) => boolean
): E[] {
  // Groups are rooms the owner made on purpose; only bots pause or sleep.
  const activities = new Map<E, BotSidebarEntryActivity>()
  const activity = (entry: E): BotSidebarEntryActivity => {
    let read = activities.get(entry)
    if (!read) {
      read = activityOf(entry)
      activities.set(entry, read)
    }
    return read
  }
  const shown = entries.filter(
    (entry) =>
      entry.kind !== 'bot' ||
      ((!view.hidePausedBots || !entry.bot.paused) &&
        (!view.hideSleepingBots || !activity(entry).asleep))
  )
  const sortGroup = (group: E[]): E[] => {
    if (view.sortBy === 'manual') {
      return group
    }
    const name = (entry: E): string => (entry.kind === 'bot' ? entry.bot.name : entry.group.name)
    if (view.sortBy === 'name') {
      const collator = new Intl.Collator(undefined, { sensitivity: 'base' })
      return group
        .map((entry, index) => ({ entry, index }))
        .sort(
          (left, right) =>
            collator.compare(name(left.entry), name(right.entry)) || left.index - right.index
        )
        .map(({ entry }) => entry)
    }
    const ranked = group.map((entry, index) => {
      const { needsYou, activityAt } = activity(entry)
      return { entry, index, needsYou, activityAt: botSidebarEntryRecency(entry, activityAt) }
    })
    return ranked
      .sort(
        (left, right) =>
          (view.sortBy === 'smart' ? Number(right.needsYou) - Number(left.needsYou) : 0) ||
          right.activityAt - left.activityAt ||
          left.index - right.index
      )
      .map(({ entry }) => entry)
  }
  if (!isPinned) {
    return sortGroup(shown)
  }
  const pinned: E[] = []
  const unpinned: E[] = []
  for (const entry of shown) {
    if (isPinned(entry)) {
      pinned.push(entry)
    } else {
      unpinned.push(entry)
    }
  }
  return [...sortGroup(pinned), ...sortGroup(unpinned)]
}
