import type { WorkerRowDisplay } from '../../settings/thread-row-display'
import type { WorkspaceViewChoice } from '../../workspace-view/workspace-view-options'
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
  /** Bots and bot groups owned by another window drop off. */
  hidePoppedOutBots: boolean
  /** A bot's worker lines with nothing running drop off, as the projects' Hide sleeping. */
  hideSleepingWorkers: boolean
  /** What worker lines show; a display choice, not a filter. */
  workerDisplay: WorkerRowDisplay
}

export const DEFAULT_BOT_SIDEBAR_VIEW: BotSidebarView = {
  sortBy: 'manual',
  hidePausedBots: false,
  hideSleepingBots: false,
  hideSharedBots: false,
  hidePoppedOutBots: false,
  hideSleepingWorkers: false,
  workerDisplay: {
    projectBadge: false,
    projectName: false,
    agentIcon: true,
    timestamp: true,
    status: true
  }
}

function normalizeWorkerDisplay(value: unknown): WorkerRowDisplay {
  const saved: Partial<Record<keyof WorkerRowDisplay, unknown>> =
    typeof value === 'object' && value !== null ? value : {}
  return {
    projectBadge: saved.projectBadge === true,
    projectName: saved.projectName === true,
    agentIcon: saved.agentIcon !== false,
    timestamp: saved.timestamp !== false,
    status: saved.status !== false
  }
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
    hidePoppedOutBots: saved.hidePoppedOutBots === true,
    hideSleepingWorkers: saved.hideSleepingWorkers === true,
    workerDisplay: normalizeWorkerDisplay(saved.workerDisplay)
  }
}

/** The view with its paused and sleeping filters off; the saved options stay as they are. */
export function withSleepingBotsRevealed(view: BotSidebarView): BotSidebarView {
  return view.hidePausedBots || view.hideSleepingBots || view.hideSleepingWorkers
    ? { ...view, hidePausedBots: false, hideSleepingBots: false, hideSleepingWorkers: false }
    : view
}

/** Whether `next` turns on a paused or sleeping filter that `view` had off. */
export function turnsOnSleepingBotFilter(view: BotSidebarView, next: BotSidebarView): boolean {
  return (
    (next.hidePausedBots && !view.hidePausedBots) ||
    (next.hideSleepingBots && !view.hideSleepingBots) ||
    (next.hideSleepingWorkers && !view.hideSleepingWorkers)
  )
}

/** How many filters are on, for the button's badge. */
export function countActiveBotSidebarFilters(view: BotSidebarView): number {
  return (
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
