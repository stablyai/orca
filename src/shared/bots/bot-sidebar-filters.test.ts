import { describe, expect, it } from 'vitest'
import {
  arrangeBotSidebarEntries,
  DEFAULT_BOT_SIDEBAR_VIEW,
  normalizeBotSidebarView,
  type BotSidebarEntryActivity
} from './bot-sidebar-view'
import { filterBotSidebarEntriesByHost, shouldShowBotHostFilter } from './bot-sidebar-host-filter'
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

  it('shows Hosts only once bots run on two computers, or while it filters', () => {
    expect(shouldShowBotHostFilter([bot('a', 'local'), bot('b', 'local')], null)).toBe(false)
    expect(shouldShowBotHostFilter([bot('a', 'local'), group('r', 'runtime:g16')], null)).toBe(true)
    expect(shouldShowBotHostFilter([bot('a', 'local')], ['local'])).toBe(true)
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
})
