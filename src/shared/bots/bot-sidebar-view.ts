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
  hidePausedBots: boolean
  /** Bots with nothing running, waiting on the owner, or unread drop off; groups stay. */
  hideSleepingBots: boolean
  /** Agents shared with this account drop off; its own stay. */
  hideSharedBots: boolean
  /** A bot's worker lines with nothing running drop off, as the projects' Hide sleeping. */
  hideSleepingWorkers: boolean
}

/** Favorites use this client's host-qualified row keys, never a paired phone's bot ids. */
export type DesktopBotSidebarView = BotSidebarView & {
  favoriteKeys?: string[]
  favoritesOnly?: boolean
}

export const DEFAULT_BOT_SIDEBAR_VIEW: BotSidebarView = {
  sortBy: 'manual',
  hidePausedBots: false,
  hideSleepingBots: false,
  hideSharedBots: false,
  hideSleepingWorkers: false
}

/** Saved or relayed options, any missing or unknown field at its default. */
export function normalizeBotSidebarView(value: unknown): BotSidebarView {
  const saved: Partial<Record<keyof BotSidebarView, unknown>> =
    typeof value === 'object' && value !== null ? value : {}
  const sortBy = BOT_SIDEBAR_SORT_CHOICES.find((choice) => choice.id === saved.sortBy)?.id
  return {
    sortBy: sortBy ?? DEFAULT_BOT_SIDEBAR_VIEW.sortBy,
    hidePausedBots: saved.hidePausedBots === true,
    hideSleepingBots: saved.hideSleepingBots === true,
    hideSharedBots: saved.hideSharedBots === true,
    hideSleepingWorkers: saved.hideSleepingWorkers === true
  }
}

export function normalizeDesktopBotSidebarView(value: unknown): DesktopBotSidebarView {
  const view = normalizeBotSidebarView(value)
  const saved: Partial<Record<keyof DesktopBotSidebarView, unknown>> =
    typeof value === 'object' && value !== null ? value : {}
  if (!Array.isArray(saved.favoriteKeys)) {
    return view
  }
  const favoriteKeys = [
    ...new Set(
      saved.favoriteKeys.filter(
        (key): key is string => typeof key === 'string' && key.includes('/')
      )
    )
  ]
  return {
    ...view,
    favoriteKeys,
    favoritesOnly: favoriteKeys.length > 0 && saved.favoritesOnly === true
  }
}

const noFavorites: ReadonlySet<string> = new Set()
const favoriteSets = new WeakMap<readonly string[], ReadonlySet<string>>()

// Row selectors and reveal checks run for every listed bot on store changes.
export function botSidebarFavorites(view: DesktopBotSidebarView): ReadonlySet<string> {
  const keys = view.favoriteKeys
  if (!keys?.length) {
    return noFavorites
  }
  let favorites = favoriteSets.get(keys)
  if (!favorites) {
    favorites = new Set(keys)
    favoriteSets.set(keys, favorites)
  }
  return favorites
}

export function hiddenByBotFavorites(
  view: DesktopBotSidebarView | undefined,
  key: string
): boolean {
  return view?.favoritesOnly === true && !botSidebarFavorites(view).has(key)
}

/** How many options differ from the default, for the button's badge. */
export function countActiveBotSidebarFilters(view: BotSidebarView): number {
  return (
    Number(view.hidePausedBots) +
    Number(view.hideSleepingBots) +
    Number(view.hideSharedBots) +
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

/** The Bots section's rows as the options list them; entries come in saved (Manual) order, which breaks ties. */
export function arrangeBotSidebarEntries<E extends ArrangedEntry>(
  entries: readonly E[],
  view: BotSidebarView,
  activityOf: (entry: E) => BotSidebarEntryActivity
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
  if (view.sortBy === 'manual') {
    return shown
  }
  const name = (entry: E): string => (entry.kind === 'bot' ? entry.bot.name : entry.group.name)
  if (view.sortBy === 'name') {
    const collator = new Intl.Collator(undefined, { sensitivity: 'base' })
    return shown
      .map((entry, index) => ({ entry, index }))
      .sort(
        (left, right) =>
          collator.compare(name(left.entry), name(right.entry)) || left.index - right.index
      )
      .map(({ entry }) => entry)
  }
  // Agent Activity ranks as the folded preview and the projects' order do: Needs you, unread, working, idle.
  const ranked = shown.map((entry, index) => {
    const { signal, activityAt } = activity(entry)
    return {
      entry,
      index,
      priority: view.sortBy === 'smart' ? botPreviewSignalPriority(signal) : 0,
      activityAt: botSidebarEntryRecency(entry, activityAt)
    }
  })
  return ranked
    .sort(
      (left, right) =>
        left.priority - right.priority ||
        right.activityAt - left.activityAt ||
        left.index - right.index
    )
    .map(({ entry }) => entry)
}
