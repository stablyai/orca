import { expect, it } from 'vitest'
import { arrangeBotSidebarEntries, normalizeBotSidebarView } from './bot-sidebar-view'
import { BotSidebarViewParam } from '../rpc-contract/client-ui/client-ui-bot-params'

it('round-trips ordered pins independently of each comparator and ignores missing IDs', () => {
  const entries = ['c', 'a', 'b', 'd'].map((id) => ({
    kind: 'bot' as const,
    bot: { id, name: id, paused: false }
  }))
  const activity = (entry: (typeof entries)[number]) => ({
    signal: null,
    activityAt: entry.bot.id.charCodeAt(0),
    asleep: false
  })
  const ids = (rows: typeof entries) => rows.map((row) => row.bot.id)
  const expected = {
    manual: ['c', 'a', 'b', 'd'],
    name: ['a', 'b', 'c', 'd'],
    recent: ['d', 'c', 'b', 'a'],
    smart: ['d', 'c', 'b', 'a']
  }
  for (const sortBy of ['manual', 'name', 'recent', 'smart'] as const) {
    const view = normalizeBotSidebarView({
      sortBy,
      pinnedBotIds: ['b', 'a', 'b', '', null, 'deleted']
    })
    const reloaded = normalizeBotSidebarView(
      JSON.parse(JSON.stringify(BotSidebarViewParam.parse(view)))
    )
    expect(reloaded.pinnedBotIds).toEqual(['local/b', 'local/a', 'local/deleted'])
    expect(ids(arrangeBotSidebarEntries(entries, reloaded, activity))).toEqual([
      'b',
      'a',
      ...expected[sortBy].filter((id) => id !== 'a' && id !== 'b')
    ])
    expect(
      ids(arrangeBotSidebarEntries(entries, { ...reloaded, pinnedBotIds: [] }, activity))
    ).toEqual(expected[sortBy])
  }
  const view = normalizeBotSidebarView({ sortBy: 'smart', pinnedBotIds: ['b'] })
  expect(
    ids(
      arrangeBotSidebarEntries(entries, view, (entry) => ({
        ...activity(entry),
        activityAt: entry.bot.id === 'a' ? 999 : activity(entry).activityAt
      }))
    )
  ).toEqual(['b', 'a', 'd', 'c'])
  expect(normalizeBotSidebarView({}).pinnedBotIds).toEqual([])
})
it('pins only the matching host and retains the other host in comparator order', () => {
  const entries = [
    { kind: 'bot' as const, bot: { id: 'same', hostId: 'local', name: 'A', paused: false } },
    { kind: 'bot' as const, bot: { id: 'same', hostId: 'remote', name: 'Z', paused: false } }
  ]
  const view = normalizeBotSidebarView({ sortBy: 'name', pinnedBotIds: ['remote/same'] })
  expect(
    arrangeBotSidebarEntries(entries, view, () => ({
      signal: null,
      activityAt: 0,
      asleep: false
    })).map((row) => row.bot.hostId)
  ).toEqual(['remote', 'local'])
})
