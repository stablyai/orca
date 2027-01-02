import { describe, expect, it } from 'vitest'
import { effectiveLarkGroupSettings, BotSchema, botLarkApps } from './bot-types'
import { stampBotLinkOwners } from './bot-link-owners'
import { applyBotUpdates } from './rpc-contract/bots-params'

function baseBotRecord() {
  return {
    id: 'bot-scout',
    name: 'Scout',
    hostId: 'local' as const,
    folder: 'scout',
    folderWorkspaceId: 'folder:scout',
    agent: 'claude' as const,
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: false, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    createdAt: 1,
    updatedAt: 1
  }
}

describe('Feishu / Lark contracts and bot schema', () => {
  it('preserves backward compatibility for BotSchema without larkApps and drops malformed larkApps', () => {
    const legacy = BotSchema.parse(baseBotRecord())
    expect(legacy.larkApps).toBeUndefined()
    expect(botLarkApps(legacy)).toEqual([])

    const withApp = BotSchema.parse({
      ...baseBotRecord(),
      larkApps: [
        {
          appId: 'cli_testapp00000001',
          region: 'feishu',
          botName: 'Scout',
          tenantName: 'Acme',
          ownerOpenId: 'ou_testowner000001',
          ownerName: 'Ada'
        }
      ]
    })
    expect(botLarkApps(withApp)).toHaveLength(1)
    expect(botLarkApps(withApp)[0]?.region).toBe('feishu')

    const malformed = BotSchema.parse({
      ...baseBotRecord(),
      larkApps: [{ appId: 'cli_testapp00000001', region: 'invalid-region' }]
    })
    expect(malformed.larkApps).toBeUndefined()
  })

  it('keeps explicit restrictions across default changes and serialized app updates', () => {
    const appId = 'cli_scout'
    const chatId = 'oc_design'
    let bot = BotSchema.parse({
      ...baseBotRecord(),
      larkApps: [
        { appId, region: 'feishu', groupRules: [{ chatId, allText: false }] },
        { appId: 'cli_other', region: 'lark' }
      ]
    })
    const read = (id: string, index = 0) => effectiveLarkGroupSettings(bot.larkApps?.[index], id)
    expect(read('oc_new')).toEqual({ allText: false })
    bot = applyBotUpdates(bot, {
      larkApps: [...bot.larkApps!, { appId: 'cli_new', region: 'lark' }]
    })
    expect(read('oc_new', 2)).toEqual({ allText: false })
    bot = applyBotUpdates(bot, {
      setLarkGroupRule: { appId, defaults: { allText: true } }
    })
    expect(read(chatId)).toEqual({ allText: false })
    expect(read('oc_new')).toEqual({ allText: true })
    expect(read(chatId, 1)).toEqual({ allText: false })
    bot = applyBotUpdates(bot, { larkApps: [{ appId, region: 'feishu' }] })
    bot = BotSchema.parse(JSON.parse(JSON.stringify(bot)))
    expect(read(chatId)).toEqual({ allText: false })
    bot = applyBotUpdates(bot, { setLarkGroupRule: { appId, rule: { chatId } } })
    expect(read(chatId)).toEqual({ allText: true })
    expect(bot.larkApps?.[0]?.groupRules).toEqual([])
  })

  it('prunes Lark Who can ask members when their larkApp is removed and stamps link owners', () => {
    const existing = BotSchema.parse({
      ...baseBotRecord(),
      larkApps: [
        { appId: 'cli_testapp00000001', region: 'lark' },
        { appId: 'cli_testapp00000002', region: 'feishu' }
      ],
      members: [
        { id: 'ou_member1', name: 'Sam', source: 'lark', workspaceId: 'cli_testapp00000001' },
        { id: 'ou_member2', name: 'Lin', source: 'lark', workspaceId: 'cli_testapp00000002' },
        { id: 'U123', name: 'Pat', source: 'slack', workspaceId: 'T1' }
      ]
    })

    const updated = applyBotUpdates(existing, {
      larkApps: [{ appId: 'cli_testapp00000002', region: 'feishu' }]
    })
    expect(updated.members).toEqual([
      { id: 'ou_member2', name: 'Lin', source: 'lark', workspaceId: 'cli_testapp00000002' },
      { id: 'U123', name: 'Pat', source: 'slack', workspaceId: 'T1' }
    ])

    const stamped = stampBotLinkOwners(existing, updated, () => 'orca_user_1')
    expect(botLarkApps(stamped)[0]?.ownerUserId).toBe('orca_user_1')
  })
})
