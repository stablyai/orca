import { describe, expect, it } from 'vitest'
import { BotSchema } from '../bot-types'
import { applyBotUpdates, BotUpdate } from '../rpc-contract/bots-params'
import {
  arrangeBotSidebarEntries,
  DEFAULT_BOT_SIDEBAR_VIEW,
  type BotSidebarEntryActivity,
  type BotSidebarSortBy
} from './bot-sidebar-view'

type Entry =
  | { kind: 'bot'; id: string; bot: { name: string; paused: boolean; pinnedAt?: number } }
  | { kind: 'group'; id: string; group: { name: string; pinnedAt?: number } }

const ACTIVITY: Record<string, BotSidebarEntryActivity> = {
  zed: { needsYou: false, activityAt: 30, asleep: false },
  pinned: { needsYou: false, activityAt: 10, asleep: true },
  crew: { needsYou: false, activityAt: 50, asleep: false },
  alpha: { needsYou: true, activityAt: 20, asleep: true },
  mid: { needsYou: false, activityAt: 40, asleep: false }
}

// Saved (Manual) order; `pinned` is a paused, asleep bot and `mid` a pinned group.
const ENTRIES: Entry[] = [
  { kind: 'bot', id: 'zed', bot: { name: 'zed', paused: true } },
  { kind: 'bot', id: 'pinned', bot: { name: 'pinned', paused: true, pinnedAt: 5 } },
  { kind: 'group', id: 'crew', group: { name: 'crew' } },
  { kind: 'bot', id: 'alpha', bot: { name: 'alpha', paused: false } },
  { kind: 'group', id: 'mid', group: { name: 'mid', pinnedAt: 1 } }
]

const arrange = (
  sortBy: BotSidebarSortBy,
  options: Partial<typeof DEFAULT_BOT_SIDEBAR_VIEW> = {},
  pinnedFirst?: boolean
): string[] =>
  arrangeBotSidebarEntries(
    ENTRIES,
    { ...DEFAULT_BOT_SIDEBAR_VIEW, ...options, sortBy },
    (entry) => ACTIVITY[entry.id]!,
    pinnedFirst === undefined ? undefined : { pinnedFirst }
  ).map((entry) => entry.id)

describe('pinned Bots rows', () => {
  it('lead the list in every sort, each part keeping that sort', () => {
    expect(arrange('manual')).toEqual(['pinned', 'mid', 'zed', 'crew', 'alpha'])
    expect(arrange('name')).toEqual(['mid', 'pinned', 'alpha', 'crew', 'zed'])
    expect(arrange('recent')).toEqual(['mid', 'pinned', 'crew', 'zed', 'alpha'])
    expect(arrange('smart')).toEqual(['mid', 'pinned', 'alpha', 'crew', 'zed'])
  })

  it('are never hidden by Hide paused or Hide sleeping bots', () => {
    expect(arrange('manual', { hidePausedBots: true, hideSleepingBots: true })).toEqual([
      'pinned',
      'mid',
      'crew'
    ])
  })

  it('take no part in a search’s order', () => {
    expect(arrange('recent', {}, false)).toEqual(['crew', 'mid', 'zed', 'alpha', 'pinned'])
    expect(arrange('manual', {}, false)).toEqual(ENTRIES.map((entry) => entry.id))
  })
})

describe('a bot’s pin on its record', () => {
  const OLD_BOT_FILE = {
    id: 'bot-1',
    name: 'Reviewer',
    hostId: 'local',
    folder: 'reviewer',
    folderWorkspaceId: 'w1',
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    createdAt: 1,
    updatedAt: 1
  }

  it('reads an older file as unpinned, survives a save and read, and junk reads as unpinned', () => {
    const old = BotSchema.parse(OLD_BOT_FILE)
    expect(old.pinnedAt).toBeUndefined()
    const pinned = applyBotUpdates(
      old,
      BotUpdate.parse({ botId: 'bot-1', updates: { pinnedAt: 7 } }).updates
    )
    expect(BotSchema.parse(JSON.parse(JSON.stringify(pinned))).pinnedAt).toBe(7)
    const unpinned = applyBotUpdates(
      pinned,
      BotUpdate.parse({ botId: 'bot-1', updates: { pinnedAt: null } }).updates
    )
    expect('pinnedAt' in unpinned).toBe(false)
    const junk = BotSchema.parse({ ...OLD_BOT_FILE, pinnedAt: 'yes' })
    expect(junk.id).toBe('bot-1')
    expect(junk.pinnedAt).toBeUndefined()
  })
})
