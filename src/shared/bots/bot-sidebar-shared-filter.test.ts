import { expect, it } from 'vitest'
import {
  DEFAULT_BOT_SIDEBAR_VIEW,
  normalizeBotSidebarView,
  withoutSharedBots
} from './bot-sidebar-view'
import { BotSidebarViewParam } from '../rpc-contract/client-ui/client-ui-bot-params'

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
