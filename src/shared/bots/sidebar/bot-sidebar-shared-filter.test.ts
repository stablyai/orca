import { expect, it } from 'vitest'
import {
  DEFAULT_BOT_SIDEBAR_VIEW,
  normalizeBotSidebarView,
  withoutSharedBots
} from './bot-sidebar-view'
import { BotSidebarViewParam } from '../../rpc-contract/client-ui/client-ui-bot-params'
import {
  botSidebarHostOptions,
  filterBotSidebarEntriesByHost,
  shouldShowBotHostFilter
} from './bot-sidebar-host-filter'

type Entry = { kind: 'bot' | 'group'; id: string; shared: boolean }

const entries: Entry[] = [
  { kind: 'bot', id: 'mine', shared: false },
  { kind: 'bot', id: 'teammate', shared: true },
  { kind: 'group', id: 'room', shared: true }
]
const ids = (list: readonly Entry[]): string[] => list.map((entry) => entry.id)

it('Hide shared agents leaves out only agents shared with this account', () => {
  const isShared = (entry: Entry): boolean => entry.shared
  expect(ids(withoutSharedBots(entries, DEFAULT_BOT_SIDEBAR_VIEW, isShared))).toEqual(ids(entries))
  const hiding = { ...DEFAULT_BOT_SIDEBAR_VIEW, hideSharedBots: true }
  expect(ids(withoutSharedBots(entries, hiding, isShared))).toEqual(['mine', 'room'])
})

it('a value saved or relayed before Hide shared agents reads it as off', () => {
  const old = { sortBy: 'name', hidePausedBots: true, hideSleepingWorkers: false }
  expect(normalizeBotSidebarView(old).hideSharedBots).toBe(false)
  expect(normalizeBotSidebarView({ hideSharedBots: 'yes' }).hideSharedBots).toBe(false)
  expect(BotSidebarViewParam.safeParse(old).success).toBe(true)
})

it("Hosts never lists, counts or filters a shared agent's host", () => {
  const shared = 'runtime:teammate-mac' as const
  const isShared = (hostId: string): boolean => hostId === shared
  const hosted = [
    { kind: 'bot' as const, bot: { hostId: 'local' as const } },
    { kind: 'bot' as const, bot: { hostId: shared } }
  ]
  // A host filter set to this computer still lists the shared agent.
  expect(filterBotSidebarEntriesByHost(hosted, ['local'], isShared)).toEqual(hosted)
  expect(filterBotSidebarEntriesByHost(hosted, ['local'])).toEqual([hosted[0]])
  // One own computer plus a shared agent is one computer: no Hosts row for the share.
  const options = botSidebarHostOptions(
    [{ id: 'local' as const }, { id: shared }],
    hosted,
    isShared
  )
  expect(options.map((host) => host.id)).toEqual(['local'])
  expect(shouldShowBotHostFilter(options.length, null)).toBe(false)
})
