import { expect, it } from 'vitest'
import type { BotWeComLink } from '../../bot-types'
import { botConnectorEntries } from './bot-connector-entries'

const baseBot = {
  slack: null,
  slackApps: [],
  slackPending: undefined,
  linear: null,
  linearWorkspaces: [],
  discordServers: [],
  teamsCompanies: [],
  telegramBots: [],
  larkApps: [],
  members: [],
  github: null,
  google: false
}

const facts = {
  slack: () => ({ workspace: null, needsOwner: false, updateNeeded: false }),
  linearNeedsOwner: () => false,
  github: { installations: [], needsOwner: false },
  google: null,
  composio: { key: 'none', added: false, unread: false, connections: [] },
  tools: null,
  words: {
    webhooks: 'Webhooks',
    viaComposio: 'via Composio',
    composioApps: 'Composio apps',
    titleSeparator: ' · '
  }
}

it('lists WeCom links with botName place and wecomBotId hints, without crashing when facts omit wecomNeedsOwner', () => {
  const links: BotWeComLink[] = [
    { wecomBotId: 'wb_aaaaaaaaaaaaaaaa', botName: '助理' },
    { wecomBotId: 'wb_bbbbbbbbbbbbbbbb', botName: '助理' }
  ]
  const rows = botConnectorEntries({ ...baseBot, wecomBots: links }, facts)
  const wecom = rows.filter((row) => row.kind === 'wecom')
  expect(wecom).toHaveLength(2)
  expect(wecom.map((row) => row.key)).toEqual([
    'wecom:wb_aaaaaaaaaaaaaaaa',
    'wecom:wb_bbbbbbbbbbbbbbbb'
  ])
  expect(wecom.every((row) => row.needsOwner === false)).toBe(true)
  expect(wecom.map((row) => row.title)).toEqual([
    { service: 'WeCom', name: 'wb_aaaaaaaaaaaaaaaa' },
    { service: 'WeCom', name: 'wb_bbbbbbbbbbbbbbbb' }
  ])
})

it('uses botName alone in the title when the two WeCom bots have different names', () => {
  const rows = botConnectorEntries(
    {
      ...baseBot,
      wecomBots: [
        { wecomBotId: 'wb_1', botName: '销售助手' },
        { wecomBotId: 'wb_2', botName: '人事助手' }
      ]
    },
    facts
  ).filter((row) => row.kind === 'wecom')
  expect(rows.map((row) => row.title)).toEqual([
    { service: 'WeCom', name: '销售助手' },
    { service: 'WeCom', name: '人事助手' }
  ])
})

it('marks WeCom needsOwner from facts and handles missing wecomBots on bot', () => {
  const row = botConnectorEntries(
    { ...baseBot, wecomBots: [{ wecomBotId: 'wb_1', botName: '销售助手' }] },
    { ...facts, wecomNeedsOwner: () => true }
  ).find((entry) => entry.kind === 'wecom')
  expect(row?.needsOwner).toBe(true)
  expect(row?.title).toEqual({ service: 'WeCom', name: '销售助手' })
  expect(botConnectorEntries(baseBot, facts).some((entry) => entry.kind === 'wecom')).toBe(false)
})
