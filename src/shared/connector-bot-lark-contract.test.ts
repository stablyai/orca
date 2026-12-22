import { describe, expect, it } from 'vitest'
import {
  LARK_GROUP_MSG_SCOPE,
  LARK_SETUP_TENANT_SCOPES,
  larkEndpoints,
  larkPermissionsImportJson
} from './connector-bot-lark-contract'
import { BotSchema, botLarkApps } from './bot-types'
import { stampBotLinkOwners } from './bot-link-owners'
import { BotUpdate, applyBotUpdates } from './rpc-contract/bots-params'
import { conversationPlaceText } from './connectors/external-conversation-link'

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
  it('retains consent only for the same app and region when replacing connections', () => {
    const bot = BotSchema.parse({
      ...baseBotRecord(),
      larkApps: [
        { appId: 'app_a', region: 'feishu', nativeProgress: true },
        { appId: 'app_b', region: 'feishu', nativeProgress: true }
      ]
    })
    const request = BotUpdate.parse({
      botId: bot.id,
      updates: {
        larkApps: [
          { appId: 'app_a', region: 'feishu', nativeProgress: false },
          { appId: 'app_b', region: 'lark' },
          { appId: 'app_c', region: 'feishu', nativeProgress: true }
        ]
      }
    })
    expect(applyBotUpdates(bot, request.updates).larkApps).toEqual([
      { appId: 'app_a', region: 'feishu', nativeProgress: true },
      { appId: 'app_b', region: 'lark', nativeProgress: undefined },
      { appId: 'app_c', region: 'feishu', nativeProgress: undefined }
    ])
  })

  it('updates one Feishu preference against the current connections and preserves a concurrent change', () => {
    const bot = BotSchema.parse({
      ...baseBotRecord(),
      larkApps: [
        { appId: 'app_a', region: 'feishu', ownerOpenId: 'ou_owner' },
        { appId: 'app_b', region: 'feishu', nativeProgress: true }
      ]
    })
    const request = BotUpdate.parse({
      botId: bot.id,
      updates: { larkNativeProgress: { appId: 'app_a', enabled: true } }
    })
    const next = applyBotUpdates(bot, request.updates)
    expect(next.larkApps).toEqual([
      { ...bot.larkApps?.[0], nativeProgress: true },
      bot.larkApps?.[1]
    ])
    expect(next).not.toHaveProperty('larkNativeProgress')
    expect(
      applyBotUpdates(next, { larkNativeProgress: { appId: 'removed', enabled: true } }).larkApps
    ).toEqual(next.larkApps)
  })

  it('maps feishu and lark regions to their official hosts', () => {
    expect(larkEndpoints('feishu')).toEqual({
      region: 'feishu',
      openApiBaseUrl: 'https://open.feishu.cn',
      accountsBaseUrl: 'https://accounts.feishu.cn',
      consoleUrl: 'https://open.feishu.cn/app',
      adminConsoleUrl: 'https://feishu.cn/admin'
    })
    expect(larkEndpoints('lark')).toEqual({
      region: 'lark',
      openApiBaseUrl: 'https://open.larksuite.com',
      accountsBaseUrl: 'https://accounts.larksuite.com',
      consoleUrl: 'https://open.larksuite.com/app',
      adminConsoleUrl: 'https://www.larksuite.com/admin'
    })
  })

  it('includes im:message.group_msg in setup scopes and manual import JSON without extra tenant or contact scopes', () => {
    expect(LARK_SETUP_TENANT_SCOPES).toContain(LARK_GROUP_MSG_SCOPE)
    expect(LARK_SETUP_TENANT_SCOPES).not.toContain('tenant:tenant:readonly')
    expect(LARK_SETUP_TENANT_SCOPES).not.toContain('contact:user.base:readonly')
    const parsed: unknown = JSON.parse(larkPermissionsImportJson())
    expect(parsed).toEqual({
      scopes: {
        tenant: [...LARK_SETUP_TENANT_SCOPES],
        user: []
      }
    })
  })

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

  it('formats Lark conversation place text as a thread', () => {
    expect(conversationPlaceText({ source: 'lark', place: 'Engineering' })).toBe(
      'the Feishu / Lark thread in Engineering'
    )
  })
})
