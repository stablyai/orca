import { describe, expect, it } from 'vitest'
import { BotSchema, botLarkApps, larkAppRequiresTopicMention } from './bot-types'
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

  it('defaults requireMentionInGroupTopics off, salvages malformed values, and toggles one app atomically', () => {
    const raw: unknown = {
      ...baseBotRecord(),
      larkApps: [
        { appId: 'cli_testapp00000001', region: 'feishu' },
        {
          appId: 'cli_testapp00000002',
          region: 'lark',
          requireMentionInGroupTopics: 'invalid'
        }
      ]
    }
    const parsed = BotSchema.parse(raw)
    expect(larkAppRequiresTopicMention(parsed, 'cli_testapp00000001')).toBe(false)
    expect(larkAppRequiresTopicMention(parsed, 'cli_testapp00000002')).toBe(false)
    expect(parsed.larkApps?.[1]?.requireMentionInGroupTopics).toBeUndefined()

    const enabled = applyBotUpdates(parsed, {
      larkTopicMention: { appId: 'cli_testapp00000001', requireMentionInGroupTopics: true }
    })
    expect(larkAppRequiresTopicMention(enabled, 'cli_testapp00000001')).toBe(true)
    expect(larkAppRequiresTopicMention(enabled, 'cli_testapp00000002')).toBe(false)
    expect('larkTopicMention' in enabled).toBe(false)

    const disabled = applyBotUpdates(enabled, {
      larkTopicMention: { appId: 'cli_testapp00000001', requireMentionInGroupTopics: false }
    })
    expect(larkAppRequiresTopicMention(disabled, 'cli_testapp00000001')).toBe(false)
    expect(disabled.larkApps?.[0]?.requireMentionInGroupTopics).toBeUndefined()
  })
})
