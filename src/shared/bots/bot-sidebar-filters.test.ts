import { describe, expect, it } from 'vitest'
import {
  arrangeBotSidebarEntries,
  DEFAULT_BOT_SIDEBAR_VIEW,
  normalizeBotSidebarView,
  togglePinnedBotId,
  type BotSidebarEntryActivity
} from './bot-sidebar-view'
import {
  botSidebarHostOptions,
  filterBotSidebarEntriesByHost,
  shouldShowBotHostFilter
} from './bot-sidebar-host-filter'
import { BotSidebarViewParam } from '../rpc-contract/client-ui/client-ui-bot-params'
import type { ExecutionHostId } from '../execution-host/execution-host'

type Entry =
  | { kind: 'bot'; id: string; bot: { name: string; paused: boolean; hostId: ExecutionHostId } }
  | { kind: 'group'; id: string; group: { name: string; hostId: ExecutionHostId } }

const bot = (id: string, hostId: ExecutionHostId, paused = false): Entry => ({
  kind: 'bot',
  id,
  bot: { name: id, paused, hostId }
})
const group = (id: string, hostId: ExecutionHostId): Entry => ({
  kind: 'group',
  id,
  group: { name: id, hostId }
})
const ids = (entries: readonly Entry[]): string[] => entries.map((entry) => entry.id)

describe('Bots host filter', () => {
  // g16 is paired but offline: its rows keep their host id, so the filter treats them like any other.
  const entries = [
    bot('mac-bot', 'local'),
    bot('g16-bot', 'runtime:g16'),
    group('g16-room', 'runtime:g16'),
    bot('win-bot', 'runtime:win')
  ]

  it('lists only the picked computers, an offline server included', () => {
    expect(ids(filterBotSidebarEntriesByHost(entries, null))).toEqual(ids(entries))
    expect(ids(filterBotSidebarEntriesByHost(entries, ['runtime:g16']))).toEqual([
      'g16-bot',
      'g16-room'
    ])
    expect(ids(filterBotSidebarEntriesByHost(entries, ['local', 'runtime:win']))).toEqual([
      'mac-bot',
      'win-bot'
    ])
  })

  it('Hosts lists only computers that run a bot, and shows from two of them', () => {
    const hosts = [
      { id: 'local' as const },
      { id: 'runtime:g16' as const },
      { id: 'runtime:idle' as const },
      { id: 'runtime:merged' as const, aliasHostIds: ['runtime:win' as const] }
    ]
    const listed = botSidebarHostOptions(hosts, entries).map((host) => host.id)
    expect(listed).toEqual(['local', 'runtime:g16', 'runtime:merged'])
    expect(botSidebarHostOptions(hosts, [bot('a', 'local')]).length).toBe(1)
    expect(shouldShowBotHostFilter(1, null)).toBe(false)
    expect(shouldShowBotHostFilter(2, null)).toBe(true)
    // While it filters it stays, so it can be undone.
    expect(shouldShowBotHostFilter(1, ['local'])).toBe(true)
  })
})

describe('Bot options saved and relayed values', () => {
  it('reads a value saved before Hide sleeping bots, and junk, as defaults', () => {
    const old = { sortBy: 'recent', hidePausedBots: true, hideSleepingWorkers: false }
    expect(normalizeBotSidebarView(old)).toEqual({ ...old, hideSleepingBots: false })
    expect(normalizeBotSidebarView({ sortBy: 'future', hideSleepingBots: 'yes' })).toEqual(
      DEFAULT_BOT_SIDEBAR_VIEW
    )
    expect(normalizeBotSidebarView(undefined)).toEqual(DEFAULT_BOT_SIDEBAR_VIEW)
    // A client from before the field still writes its options.
    expect(BotSidebarViewParam.safeParse(old).success).toBe(true)
  })

  it('Hide sleeping bots drops asleep bots only, and an old value hides none', () => {
    const entries = [
      bot('asleep', 'local'),
      bot('working', 'local'),
      group('asleep-room', 'local'),
      bot('paused', 'local', true)
    ]
    const asleep = new Set(['asleep', 'asleep-room', 'paused'])
    const activityOf = (entry: Entry): BotSidebarEntryActivity => ({
      asleep: asleep.has(entry.id),
      needsYou: false,
      activityAt: 0
    })
    // What the phone does with a host's relayed view from before the field.
    const old = normalizeBotSidebarView({ sortBy: 'manual', hidePausedBots: false })
    expect(ids(arrangeBotSidebarEntries(entries, old, activityOf))).toEqual(ids(entries))
    const hiding = { ...DEFAULT_BOT_SIDEBAR_VIEW, hideSleepingBots: true }
    expect(ids(arrangeBotSidebarEntries(entries, hiding, activityOf))).toEqual([
      'working',
      'asleep-room'
    ])
  })

  it('normalizes and toggles pinnedBotIds while preserving backwards compatibility', () => {
    expect(
      normalizeBotSidebarView({
        sortBy: 'recent',
        hidePausedBots: false,
        hideSleepingWorkers: false,
        pinnedBotIds: ['local/lead', '', 42, 'local/lead', 'local/team']
      })
    ).toEqual({
      sortBy: 'recent',
      hidePausedBots: false,
      hideSleepingBots: false,
      hideSleepingWorkers: false,
      pinnedBotIds: ['local/lead', 'local/team']
    })
    expect(togglePinnedBotId(undefined, 'local/lead')).toEqual(['local/lead'])
    expect(togglePinnedBotId(['local/lead', 'local/team'], 'local/lead')).toEqual(['local/team'])
    expect(
      BotSidebarViewParam.safeParse({
        sortBy: 'smart',
        hidePausedBots: false,
        hideSleepingWorkers: false,
        pinnedBotIds: ['local/lead']
      }).success
    ).toBe(true)
  })

  it('keeps pinned bots and groups on top across manual, name, recent, and smart sorts', () => {
    const entries = [
      bot('zeta', 'local'),
      bot('alpha', 'local'),
      group('core-team', 'local'),
      bot('beta', 'local')
    ]
    const activityById: Record<string, BotSidebarEntryActivity> = {
      zeta: { asleep: false, needsYou: true, activityAt: 400 },
      alpha: { asleep: false, needsYou: false, activityAt: 300 },
      'core-team': { asleep: false, needsYou: false, activityAt: 100 },
      beta: { asleep: false, needsYou: false, activityAt: 200 }
    }
    const pinned = new Set(['core-team', 'beta'])
    const isPinned = (entry: Entry): boolean => pinned.has(entry.id)
    const activityOf = (entry: Entry): BotSidebarEntryActivity => activityById[entry.id]!

    expect(
      ids(
        arrangeBotSidebarEntries(
          entries,
          { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'manual' },
          activityOf,
          isPinned
        )
      )
    ).toEqual(['core-team', 'beta', 'zeta', 'alpha'])

    expect(
      ids(
        arrangeBotSidebarEntries(
          entries,
          { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'recent' },
          activityOf,
          isPinned
        )
      )
    ).toEqual(['beta', 'core-team', 'zeta', 'alpha'])

    expect(
      ids(
        arrangeBotSidebarEntries(
          entries,
          { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'smart' },
          activityOf,
          isPinned
        )
      )
    ).toEqual(['beta', 'core-team', 'zeta', 'alpha'])

    expect(
      ids(
        arrangeBotSidebarEntries(
          entries,
          { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'name' },
          activityOf,
          isPinned
        )
      )
    ).toEqual(['beta', 'core-team', 'alpha', 'zeta'])
  })
})
