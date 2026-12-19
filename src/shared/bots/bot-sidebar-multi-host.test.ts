import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '../remote-runtime/relay/relayed-wsl-host-id'
import { dedupeMultiHostBots } from './bot-sidebar-multi-host'
import {
  arrangeBotSidebarEntries,
  DEFAULT_BOT_SIDEBAR_VIEW,
  type BotSidebarEntryActivity
} from './bot-sidebar-view'

type TestBot = {
  id: string
  name: string
  folderWorkspaceId: string
  hostId: ExecutionHostId
  paused: boolean
  createdAt: number
}

const MAC_STUDIO = LOCAL_EXECUTION_HOST_ID
const ORCA_HA_DIRECT = toRuntimeExecutionHostId('orca-ha')
const ORCA_HA_RELAYED = toRuntimeExecutionHostId(
  toRelayedWslHostEnvironmentId({
    pairedEnvironmentId: 'mac-studio',
    hostEnvironmentId: 'orca-ha'
  })
)

const makeBot = (id: string, name: string, hostId: ExecutionHostId, createdAt = 100): TestBot => ({
  id,
  name,
  folderWorkspaceId: `fw-${id}`,
  hostId,
  paused: false,
  createdAt
})

describe('multi-host bots deduplication and global sorting (Desktop/Web)', () => {
  it('deduplicates bots appearing on both direct and relayed routes, preferring live and more direct routes', () => {
    const directHa = makeBot('ha-1', 'Home Assistant', ORCA_HA_DIRECT)
    const relayedHa = makeBot('ha-1', 'Home Assistant', ORCA_HA_RELAYED)
    const localMac = makeBot('mac-1', 'Central Command', MAC_STUDIO)

    const live = new Set<ExecutionHostId>([MAC_STUDIO, ORCA_HA_DIRECT, ORCA_HA_RELAYED])
    const deduped = dedupeMultiHostBots([relayedHa, localMac, directHa], (id) => live.has(id))
    expect(deduped.map((b) => `${b.id}@${b.hostId}`)).toEqual([
      `mac-1@${MAC_STUDIO}`,
      `ha-1@${ORCA_HA_DIRECT}`
    ])

    // If direct route is offline while relayed route is live, prefer the live relayed route.
    const onlyRelayedLive = new Set<ExecutionHostId>([MAC_STUDIO, ORCA_HA_RELAYED])
    const liveWins = dedupeMultiHostBots([directHa, relayedHa, localMac], (id) =>
      onlyRelayedLive.has(id)
    )
    expect(liveWins.map((b) => `${b.id}@${b.hostId}`)).toEqual([
      `ha-1@${ORCA_HA_RELAYED}`,
      `mac-1@${MAC_STUDIO}`
    ])
  })

  it('interleaves mac-studio and orca-ha bots globally by Needs you and recency, independent of host arrival order', () => {
    const macOld = makeBot('mac-old', 'Mac Old', MAC_STUDIO, 100)
    const macNew = makeBot('mac-new', 'Mac New', MAC_STUDIO, 100)
    const haNeedsYou = makeBot('ha-needs', 'HA Needs You', ORCA_HA_DIRECT, 100)
    const haRecent = makeBot('ha-recent', 'HA Recent', ORCA_HA_DIRECT, 100)
    const haTieA = makeBot('ha-tie-a', 'Alpha Tie', ORCA_HA_DIRECT, 100)
    const macTieZ = makeBot('mac-tie-z', 'Zulu Tie', MAC_STUDIO, 100)

    const activityById: Record<string, BotSidebarEntryActivity> = {
      'mac-old': { signal: null, activityAt: 200, asleep: false },
      'mac-new': { signal: null, activityAt: 900, asleep: false },
      'ha-needs': { signal: 'attention', activityAt: 150, asleep: false },
      'ha-recent': { signal: null, activityAt: 600, asleep: false },
      'ha-tie-a': { signal: null, activityAt: 200, asleep: false },
      'mac-tie-z': { signal: null, activityAt: 200, asleep: false }
    }

    const toEntries = (bots: TestBot[]) => bots.map((bot) => ({ kind: 'bot' as const, bot }))
    const smartView = { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'smart' as const }

    const orderMacFirst = arrangeBotSidebarEntries(
      toEntries([macOld, macNew, macTieZ, haNeedsYou, haRecent, haTieA]),
      smartView,
      (entry) => activityById[entry.bot.id]!
    ).map((entry) => entry.bot.id)

    const orderHaFirst = arrangeBotSidebarEntries(
      toEntries([haNeedsYou, haRecent, haTieA, macOld, macNew, macTieZ]),
      smartView,
      (entry) => activityById[entry.bot.id]!
    ).map((entry) => entry.bot.id)

    // Expected global order:
    // 1. ha-needs (Needs you, even though activityAt=150)
    // 2. mac-new (activityAt=900)
    // 3. ha-recent (activityAt=600)
    // 4-6. activityAt=200 tie broken deterministically by name: Alpha Tie, Mac Old, Zulu Tie
    const expected = ['ha-needs', 'mac-new', 'ha-recent', 'ha-tie-a', 'mac-old', 'mac-tie-z']
    expect(orderMacFirst).toEqual(expected)
    expect(orderHaFirst).toEqual(expected)
  })
})
