import type { WorkspaceViewChoice } from '../workspace-view/workspace-view-options'
import { botPreviewSignalPriority, type BotPreviewSignal } from './bot-collapsed-preview'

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
  /** Unpinned bots and groups drop off; pinned entries stay. */
  pinnedOnly: boolean
  hidePausedBots: boolean
  /** Bots with nothing running, waiting on the owner, or unread drop off; groups stay. */
  hideSleepingBots: boolean
  /** Agents shared with this account drop off; its own stay. */
  hideSharedBots: boolean
  /** Bots and bot groups owned by another window drop off. */
  hidePoppedOutBots: boolean
  /** A bot's worker lines with nothing running drop off, as the projects' Hide sleeping. */
  hideSleepingWorkers: boolean
}

export const DEFAULT_BOT_SIDEBAR_VIEW: BotSidebarView = {
  sortBy: 'manual',
  pinnedOnly: false,
  hidePausedBots: false,
  hideSleepingBots: false,
  hideSharedBots: false,
  hidePoppedOutBots: false,
  hideSleepingWorkers: false
}

const BOT_SIDEBAR_PINNED_KEYS_MAX = 2000
const BOT_SIDEBAR_PINNED_KEY_MAX_LENGTH = 512

/** Saved or relayed pinned entry keys (`<hostId>/<id>`), deduplicated and bounded. */
export function normalizeBotSidebarPinnedKeys(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return []
  }
  const seen = new Set<string>()
  const keys: string[] = []
  for (const item of value) {
    if (keys.length >= BOT_SIDEBAR_PINNED_KEYS_MAX) {
      break
    }
    if (
      typeof item === 'string' &&
      item.length > 0 &&
      item.length <= BOT_SIDEBAR_PINNED_KEY_MAX_LENGTH &&
      !seen.has(item)
    ) {
      seen.add(item)
      keys.push(item)
    }
  }
  return keys
}

/** Adds or removes pinned entry keys, returning `current` unchanged when nothing changes. */
export function withBotSidebarPinnedKeys(
  current: readonly string[],
  keys: readonly string[],
  pinned: boolean
): readonly string[] {
  if (keys.length === 0) {
    return current
  }
  if (pinned) {
    const existing = new Set(current)
    const added: string[] = []
    for (const key of keys) {
      if (
        key.length > 0 &&
        key.length <= BOT_SIDEBAR_PINNED_KEY_MAX_LENGTH &&
        !existing.has(key) &&
        current.length + added.length < BOT_SIDEBAR_PINNED_KEYS_MAX
      ) {
        existing.add(key)
        added.push(key)
      }
    }
    return added.length > 0 ? [...current, ...added] : current
  }
  const removing = new Set(keys)
  const next = current.filter((key) => !removing.has(key))
  return next.length === current.length ? current : next
}

/** Saved or relayed options, any missing or unknown field at its default. */
export function normalizeBotSidebarView(value: unknown): BotSidebarView {
  const saved: Partial<Record<keyof BotSidebarView, unknown>> =
    typeof value === 'object' && value !== null ? value : {}
  const sortBy = BOT_SIDEBAR_SORT_CHOICES.find((choice) => choice.id === saved.sortBy)?.id
  return {
    sortBy: sortBy ?? DEFAULT_BOT_SIDEBAR_VIEW.sortBy,
    pinnedOnly: saved.pinnedOnly === true,
    hidePausedBots: saved.hidePausedBots === true,
    hideSleepingBots: saved.hideSleepingBots === true,
    hideSharedBots: saved.hideSharedBots === true,
    hidePoppedOutBots: saved.hidePoppedOutBots === true,
    hideSleepingWorkers: saved.hideSleepingWorkers === true
  }
}

/** How many options differ from the default, for the button's badge. */
export function countActiveBotSidebarFilters(view: BotSidebarView): number {
  return (
    Number(view.pinnedOnly) +
    Number(view.hidePausedBots) +
    Number(view.hideSleepingBots) +
    Number(view.hideSharedBots) +
    Number(view.hidePoppedOutBots) +
    Number(view.hideSleepingWorkers)
  )
}

/** Hide shared agents leaves out agents shared with this account; groups are always its own. */
export function withoutSharedBots<E extends { kind: 'bot' | 'group' }>(
  entries: readonly E[],
  view: BotSidebarView,
  isShared: (entry: E) => boolean
): readonly E[] {
  return view.hideSharedBots
    ? entries.filter((entry) => entry.kind !== 'bot' || !isShared(entry))
    : entries
}

/** Hide popped-out bots leaves out bots and bot groups owned by another window. */
export function withoutPoppedOutBots<E extends { kind: 'bot' | 'group' }>(
  entries: readonly E[],
  view: BotSidebarView,
  isPoppedOut: (entry: E) => boolean
): readonly E[] {
  return view.hidePoppedOutBots ? entries.filter((entry) => !isPoppedOut(entry)) : entries
}

type ArrangedEntry =
  | { kind: 'bot'; bot: { name: string; paused: boolean; createdAt?: unknown } }
  | { kind: 'group'; group: { name: string; createdAt?: unknown } }

export type BotSidebarEntryActivity = {
  /** What its row shows the owner, as the folded preview reads a bot: Needs you, unread or working. */
  signal: BotPreviewSignal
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

/** Stable partition putting pinned items first while keeping each side's relative order. */
export function partitionPinnedEntries<T>(
  items: readonly T[],
  isPinned?: (item: T) => boolean
): T[] {
  if (!isPinned || items.length < 2) {
    return [...items]
  }
  const pinned: T[] = []
  const unpinned: T[] = []
  for (const item of items) {
    if (isPinned(item)) {
      pinned.push(item)
    } else {
      unpinned.push(item)
    }
  }
  return pinned.length > 0 && unpinned.length > 0 ? [...pinned, ...unpinned] : [...items]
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
  const pinnedMap = isPinned ? new Map<E, boolean>() : null
  const pinned = (entry: E): boolean => {
    if (!isPinned || !pinnedMap) {
      return false
    }
    let read = pinnedMap.get(entry)
    if (read === undefined) {
      read = isPinned(entry)
      pinnedMap.set(entry, read)
    }
    return read
  }
  const shown = entries.filter(
    (entry) =>
      (!view.pinnedOnly || pinned(entry)) &&
      (entry.kind !== 'bot' ||
        ((!view.hidePausedBots || !entry.bot.paused) &&
          (!view.hideSleepingBots || !activity(entry).asleep)))
  )
  if (view.sortBy === 'manual') {
    return isPinned ? partitionPinnedEntries(shown, pinned) : shown
  }
  const name = (entry: E): string => (entry.kind === 'bot' ? entry.bot.name : entry.group.name)
  if (view.sortBy === 'name') {
    const collator = new Intl.Collator(undefined, { sensitivity: 'base' })
    return shown
      .map((entry, index) => ({ entry, index, isPinned: pinned(entry) }))
      .sort(
        (left, right) =>
          Number(right.isPinned) - Number(left.isPinned) ||
          collator.compare(name(left.entry), name(right.entry)) ||
          left.index - right.index
      )
      .map(({ entry }) => entry)
  }
  // Agent Activity ranks as the folded preview and the projects' order do: Needs you, unread, working, idle.
  const ranked = shown.map((entry, index) => {
    const { signal, activityAt } = activity(entry)
    return {
      entry,
      index,
      isPinned: pinned(entry),
      priority: view.sortBy === 'smart' ? botPreviewSignalPriority(signal) : 0,
      activityAt: botSidebarEntryRecency(entry, activityAt)
    }
  })
  return ranked
    .sort(
      (left, right) =>
        Number(right.isPinned) - Number(left.isPinned) ||
        left.priority - right.priority ||
        right.activityAt - left.activityAt ||
        left.index - right.index
    )
    .map(({ entry }) => entry)
}
