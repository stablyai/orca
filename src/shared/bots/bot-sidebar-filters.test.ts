import { describe, expect, it } from 'vitest'
import {
  arrangeBotSidebarEntries,
  botSidebarManualDropOrders,
  countActiveBotSidebarFilters,
  DEFAULT_BOT_SIDEBAR_VIEW,
  normalizeBotSidebarView,
  withoutPoppedOutBots,
  withPinnedBotsFirst,
  type BotSidebarEntryActivity,
  type BotSidebarSortBy
} from './bot-sidebar-view'
import {
  botSidebarHostOptions,
  filterBotSidebarEntriesByHost,
  shouldShowBotHostFilter
} from './bot-sidebar-host-filter'
import { sortBotsBySidebarOrder } from './bot-homes'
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
    expect(normalizeBotSidebarView(old)).toEqual({
      ...old,
      hideSleepingBots: false,
      hideSharedBots: false,
      hidePoppedOutBots: false,
      pinnedIds: []
    })
    expect(normalizeBotSidebarView({ sortBy: 'future', hideSleepingBots: 'yes' })).toEqual(
      DEFAULT_BOT_SIDEBAR_VIEW
    )
    expect(normalizeBotSidebarView(undefined)).toEqual(DEFAULT_BOT_SIDEBAR_VIEW)
    // A client from before the field still writes its options.
    expect(BotSidebarViewParam.safeParse(old).success).toBe(true)
  })

  it('keeps saved pins through a reload and ui.set, dropping junk and repeats', () => {
    const saved = normalizeBotSidebarView({ pinnedIds: ['local/a', 7, 'ssh:box/b', 'local/a'] })
    expect(saved.pinnedIds).toEqual(['local/a', 'ssh:box/b'])
    expect(normalizeBotSidebarView({ pinnedIds: 'local/a' }).pinnedIds).toEqual([])
    expect(BotSidebarViewParam.parse(saved).pinnedIds).toEqual(['local/a', 'ssh:box/b'])
  })

  it('lists pinned rows first in every sort, in pin order, and the rest in that sort', () => {
    const entries = [bot('b', 'local'), group('room', 'local'), bot('a', 'local')]
    entries.push(bot('c', 'local'), bot('e', 'local'))
    const facts: Record<string, Omit<BotSidebarEntryActivity, 'asleep'>> = {
      b: { signal: null, activityAt: 1 },
      room: { signal: 'unread', activityAt: 2 },
      a: { signal: null, activityAt: 4 },
      c: { signal: null, activityAt: 3 },
      e: { signal: null, activityAt: 5 }
    }
    const activityOf = (entry: Entry): BotSidebarEntryActivity => ({
      asleep: false,
      ...facts[entry.id]!
    })
    const listed = (sortBy: BotSidebarSortBy, pinnedIds: string[]): string[] =>
      withPinnedBotsFirst(
        ids(arrangeBotSidebarEntries(entries, { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy }, activityOf)),
        pinnedIds
      )
    // c was pinned first; a pin whose bot is gone changes nothing.
    const pins = ['c', 'gone', 'b']
    expect(listed('manual', pins)).toEqual(['c', 'b', 'room', 'a', 'e'])
    expect(listed('smart', pins)).toEqual(['c', 'b', 'room', 'e', 'a'])
    expect(listed('recent', pins)).toEqual(['c', 'b', 'e', 'a', 'room'])
    expect(listed('name', pins)).toEqual(['c', 'b', 'a', 'e', 'room'])
    // Unpinned, c goes back to its place in the sort.
    expect(listed('manual', ['b'])).toEqual(['b', 'room', 'a', 'c', 'e'])
  })

  it('a Manual drop keeps pinned and filtered-out rows in their own places', () => {
    // Never dragged, so nothing has a saved order yet: newest first. q and a are pinned, h is filtered out.
    const saved = ['e', 'q', 'h', 'p', 'n', 'a']
    const drags = ['e', 'p', 'n']
    // The rows that drag as a drop leaves them: n dragged above e.
    const byId = new Map(botSidebarManualDropOrders(saved, drags, ['n', 'e', 'p']))
    const reread = sortBotsBySidebarOrder(saved.map((id) => ({ id, sidebarOrder: byId.get(id) })))
    // Unpinned and shown again, q, h and a list where they were; only n moved.
    expect(reread.map(({ id }) => id)).toEqual(['n', 'q', 'h', 'e', 'p', 'a'])
    // A drop that doesn't order exactly the rows that drag now is stale: nothing is saved.
    expect(botSidebarManualDropOrders(saved, drags, ['n', 'e'])).toBeNull()
    expect(botSidebarManualDropOrders(saved, drags, ['n', undefined, 'e', 'p'])).toBeNull()
    expect(botSidebarManualDropOrders(saved, drags, ['n', 'e', 'gone'])).toBeNull()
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
      signal: null,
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
  it('Hide popped-out bots drops bots and bot groups owned by another window with no attention exception, keeping main-owned bots and groups', () => {
    const entries = [
      bot('main-bot', 'local'),
      bot('popped-urgent', 'local'),
      bot('popped-remote', 'runtime:g16'),
      group('main-group', 'local'),
      group('popped-group', 'local'),
      group('popped-remote-group', 'runtime:g16')
    ]
    const poppedOut = new Set([
      'popped-urgent',
      'popped-remote',
      'popped-group',
      'popped-remote-group'
    ])
    const isPoppedOut = (entry: Entry): boolean => poppedOut.has(entry.id)

    expect(DEFAULT_BOT_SIDEBAR_VIEW.hidePoppedOutBots).toBe(false)
    expect(countActiveBotSidebarFilters(DEFAULT_BOT_SIDEBAR_VIEW)).toBe(0)
    expect(ids(withoutPoppedOutBots(entries, DEFAULT_BOT_SIDEBAR_VIEW, isPoppedOut))).toEqual(
      ids(entries)
    )

    const hiding = { ...DEFAULT_BOT_SIDEBAR_VIEW, hidePoppedOutBots: true }
    expect(countActiveBotSidebarFilters(hiding)).toBe(1)
    expect(BotSidebarViewParam.safeParse(hiding).success).toBe(true)
    expect(normalizeBotSidebarView({ hidePoppedOutBots: 'yes' }).hidePoppedOutBots).toBe(false)
    expect(normalizeBotSidebarView({ hidePoppedOutBots: true }).hidePoppedOutBots).toBe(true)

    const filtered = withoutPoppedOutBots(entries, hiding, isPoppedOut)
    expect(ids(filtered)).toEqual(['main-bot', 'main-group'])
    // Even if popped-urgent needs attention, arranging the filtered entries never brings it back.
    expect(
      ids(
        arrangeBotSidebarEntries(filtered, hiding, (entry) => ({
          asleep: false,
          signal: entry.id === 'popped-urgent' || entry.id === 'popped-group' ? 'attention' : null,
          activityAt: 1000
        }))
      )
    ).toEqual(['main-bot', 'main-group'])
  })

  it('Agent Activity ranks Needs you, unread, working, then idle; Recent reads recency alone', () => {
    const entries = [
      bot('idle', 'local'),
      bot('working', 'local'),
      group('unread-room', 'local'),
      bot('needs-you', 'local')
    ]
    const facts: Record<string, Omit<BotSidebarEntryActivity, 'asleep'>> = {
      idle: { signal: null, activityAt: 4 },
      working: { signal: 'working', activityAt: 3 },
      'unread-room': { signal: 'unread', activityAt: 2 },
      'needs-you': { signal: 'attention', activityAt: 1 }
    }
    const activityOf = (entry: Entry): BotSidebarEntryActivity => ({
      asleep: false,
      ...facts[entry.id]!
    })
    const smart = { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'smart' as const }
    expect(ids(arrangeBotSidebarEntries(entries, smart, activityOf))).toEqual([
      'needs-you',
      'unread-room',
      'working',
      'idle'
    ])
    const recent = { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'recent' as const }
    expect(ids(arrangeBotSidebarEntries(entries, recent, activityOf))).toEqual(ids(entries))
  })
})
