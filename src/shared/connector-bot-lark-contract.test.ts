import { describe, expect, it } from 'vitest'
import {
  LARK_GROUP_MSG_SCOPE,
  LARK_SETUP_TENANT_SCOPES,
  larkEndpoints,
  larkOwnerDmRefusalLine,
  larkPermissionsImportJson
} from './connector-bot-lark-contract'
import { BotSchema, botLarkApps } from './bot-types'
import { stampBotLinkOwners } from './bot-link-owners'
import { applyBotUpdates } from './rpc-contract/bots-params'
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

  describe('a refusal line for a Lark host that could not start', () => {
    it('names the reason, and reads plainly for unreadable credentials', () => {
      expect(
        larkOwnerDmRefusalLine({
          ok: false,
          refusal: 'connector_start_failed',
          error: 'host_start_failed'
        })
      ).toContain("couldn't start on this computer (host_start_failed)")
      expect(
        larkOwnerDmRefusalLine({
          ok: false,
          refusal: 'connector_start_failed',
          error: 'credentials_unreadable'
        })
      ).toContain('(the saved credentials are unreadable)')
      expect(larkOwnerDmRefusalLine({ ok: false, refusal: 'connector_start_failed' })).toContain(
        "couldn't start on this computer, so nothing was posted"
      )
    })
  })
})
