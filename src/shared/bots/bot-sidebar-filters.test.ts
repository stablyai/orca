import { describe, expect, it } from 'vitest'
import {
  arrangeBotSidebarEntries,
  countActiveBotSidebarFilters,
  DEFAULT_BOT_SIDEBAR_VIEW,
  normalizeBotSidebarPinnedKeys,
  normalizeBotSidebarView,
  withBotSidebarPinnedKeys,
  withoutPoppedOutBots,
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
    expect(normalizeBotSidebarView(old)).toEqual({
      ...old,
      pinnedOnly: false,
      hideSleepingBots: false,
      hideSharedBots: false,
      hidePoppedOutBots: false
    })
    expect(
      normalizeBotSidebarView({ sortBy: 'future', pinnedOnly: 'yes', hideSleepingBots: 'yes' })
    ).toEqual(DEFAULT_BOT_SIDEBAR_VIEW)
    expect(normalizeBotSidebarView(undefined)).toEqual(DEFAULT_BOT_SIDEBAR_VIEW)
    // A client from before the field still writes its options.
    expect(BotSidebarViewParam.safeParse(old).success).toBe(true)
    expect(BotSidebarViewParam.safeParse({ ...old, pinnedOnly: true }).success).toBe(true)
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

  it('normalizes and updates pinned entry keys without mutating or breaking identity on no-ops', () => {
    expect(normalizeBotSidebarPinnedKeys(undefined)).toEqual([])
    expect(normalizeBotSidebarPinnedKeys(['local/a', '', 42, 'local/a', 'runtime:g16/b'])).toEqual([
      'local/a',
      'runtime:g16/b'
    ])

    const initial = ['local/a']
    expect(withBotSidebarPinnedKeys(initial, ['local/a'], true)).toBe(initial)
    expect(withBotSidebarPinnedKeys(initial, ['local/missing'], false)).toBe(initial)

    const added = withBotSidebarPinnedKeys(initial, ['local/b', 'local/a', ''], true)
    expect(added).toEqual(['local/a', 'local/b'])

    const removed = withBotSidebarPinnedKeys(added, ['local/a'], false)
    expect(removed).toEqual(['local/b'])
  })

  it('keeps pinned bots at the top across all sort modes and filters with Pinned only', () => {
    const entries: Entry[] = [
      bot('delta', 'local'),
      bot('charlie', 'local'),
      bot('bravo', 'local'),
      bot('alpha', 'local'),
      bot('echo', 'local'),
      bot('foxtrot', 'local'),
      bot('golf', 'local'),
      bot('hotel', 'local')
    ]
    const facts: Record<string, Omit<BotSidebarEntryActivity, 'asleep'>> = {
      delta: { signal: 'attention', activityAt: 800 },
      charlie: { signal: 'unread', activityAt: 700 },
      bravo: { signal: 'working', activityAt: 600 },
      alpha: { signal: null, activityAt: 500 },
      echo: { signal: null, activityAt: 400 },
      foxtrot: { signal: null, activityAt: 300 },
      golf: { signal: 'working', activityAt: 200 },
      hotel: { signal: null, activityAt: 100 }
    }
    const activityOf = (entry: Entry): BotSidebarEntryActivity => ({
      asleep: false,
      ...facts[entry.id]!
    })

    // Pin two of eight bots and verify pinned-first across every sort mode.
    const twoPinned = new Set(['golf', 'echo'])
    const isTwoPinned = (entry: Entry) => twoPinned.has(entry.id)

    expect(
      ids(
        arrangeBotSidebarEntries(
          entries,
          { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'manual' },
          activityOf,
          isTwoPinned
        )
      )
    ).toEqual(['echo', 'golf', 'delta', 'charlie', 'bravo', 'alpha', 'foxtrot', 'hotel'])

    expect(
      ids(
        arrangeBotSidebarEntries(
          entries,
          { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'name' },
          activityOf,
          isTwoPinned
        )
      )
    ).toEqual(['echo', 'golf', 'alpha', 'bravo', 'charlie', 'delta', 'foxtrot', 'hotel'])

    expect(
      ids(
        arrangeBotSidebarEntries(
          entries,
          { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'smart' },
          activityOf,
          isTwoPinned
        )
      )
    ).toEqual(['golf', 'echo', 'delta', 'charlie', 'bravo', 'alpha', 'foxtrot', 'hotel'])

    expect(
      ids(
        arrangeBotSidebarEntries(
          entries,
          { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'recent' },
          activityOf,
          isTwoPinned
        )
      )
    ).toEqual(['echo', 'golf', 'delta', 'charlie', 'bravo', 'alpha', 'foxtrot', 'hotel'])

    // Enable Pinned only -> only the two pinned bots appear.
    const pinnedOnlyView = { ...DEFAULT_BOT_SIDEBAR_VIEW, pinnedOnly: true }
    expect(countActiveBotSidebarFilters(pinnedOnlyView)).toBe(1)
    expect(ids(arrangeBotSidebarEntries(entries, pinnedOnlyView, activityOf, isTwoPinned))).toEqual(
      ['echo', 'golf']
    )

    // Unpin one -> list immediately shrinks to one.
    const onePinned = new Set(['golf'])
    const isOnePinned = (entry: Entry) => onePinned.has(entry.id)
    expect(ids(arrangeBotSidebarEntries(entries, pinnedOnlyView, activityOf, isOnePinned))).toEqual(
      ['golf']
    )

    // Turn off Pinned only -> all eight appear again with the remaining pinned bot at the top.
    expect(
      ids(arrangeBotSidebarEntries(entries, DEFAULT_BOT_SIDEBAR_VIEW, activityOf, isOnePinned))
    ).toEqual(['golf', 'delta', 'charlie', 'bravo', 'alpha', 'echo', 'foxtrot', 'hotel'])

    // Pinned only with 0 pinned bots returns an empty list cleanly.
    expect(ids(arrangeBotSidebarEntries(entries, pinnedOnlyView, activityOf, () => false))).toEqual(
      []
    )
  })
})
