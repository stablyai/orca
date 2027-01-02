import { describe, expect, it } from 'vitest'
import { BotSchema, botLarkApps } from './bot-types'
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

  it('defaults larkGroupRegexTriggers off, applies atomic upsert/toggle/edit/clear, and prunes on app removal', () => {
    const legacy = BotSchema.parse(baseBotRecord())
    expect(legacy.larkGroupRegexTriggers).toBeUndefined()

    const malformed = BotSchema.parse({
      ...baseBotRecord(),
      larkGroupRegexTriggers: [{ appId: '', chatId: 'oc_1', enabled: true, pattern: 'hi' }]
    })
    expect(malformed.larkGroupRegexTriggers).toBeUndefined()

    const bot = BotSchema.parse({
      ...baseBotRecord(),
      larkApps: [
        { appId: 'cli_testapp00000001', region: 'feishu' },
        { appId: 'cli_testapp00000002', region: 'lark' }
      ]
    })

    const addedA = applyBotUpdates(bot, {
      setLarkGroupRegexTrigger: {
        appId: 'cli_testapp00000001',
        chatId: 'oc_grp_a',
        chatName: 'Oncall',
        rule: { enabled: true, pattern: '  ^(告警|oncall\\b)  ' }
      }
    })
    const addedB = applyBotUpdates(addedA, {
      setLarkGroupRegexTrigger: {
        appId: 'cli_testapp00000002',
        chatId: 'oc_grp_b',
        chatName: 'Ops',
        rule: { enabled: true, pattern: 'incident' }
      }
    })
    const ruleIdA = addedB.larkGroupRegexTriggers?.[0]?.ruleId
    const ruleIdB = addedB.larkGroupRegexTriggers?.[1]?.ruleId
    expect(typeof ruleIdA).toBe('string')
    expect(typeof ruleIdB).toBe('string')
    expect(ruleIdA).not.toBe(ruleIdB)
    expect(addedB.larkGroupRegexTriggers).toEqual([
      {
        appId: 'cli_testapp00000001',
        chatId: 'oc_grp_a',
        chatName: 'Oncall',
        ruleId: ruleIdA,
        enabled: true,
        pattern: '^(告警|oncall\\b)'
      },
      {
        appId: 'cli_testapp00000002',
        chatId: 'oc_grp_b',
        chatName: 'Ops',
        ruleId: ruleIdB,
        enabled: true,
        pattern: 'incident'
      }
    ])

    // Disable preserves the pattern and chatName; edit replaces pattern; clear deletes only that group.
    const disabled = applyBotUpdates(addedB, {
      setLarkGroupRegexTrigger: {
        appId: 'cli_testapp00000001',
        chatId: 'oc_grp_a',
        rule: { enabled: false, pattern: '^(告警|oncall)\\b' }
      }
    })
    expect(disabled.larkGroupRegexTriggers?.[0]).toMatchObject({
      chatId: 'oc_grp_a',
      chatName: 'Oncall',
      enabled: false,
      pattern: '^(告警|oncall)\\b'
    })

    const edited = applyBotUpdates(disabled, {
      setLarkGroupRegexTrigger: {
        appId: 'cli_testapp00000001',
        chatId: 'oc_grp_a',
        rule: { enabled: true, pattern: '^P0[:：]' }
      }
    })
    expect(edited.larkGroupRegexTriggers?.[0]?.pattern).toBe('^P0[:：]')

    expect(() =>
      applyBotUpdates(edited, {
        setLarkGroupRegexTrigger: {
          appId: 'cli_testapp00000001',
          chatId: 'oc_grp_a',
          rule: { enabled: true, pattern: '(a+)+$' }
        }
      })
    ).toThrow('lark_group_regex_unsafe_pattern')

    // Removing app 1 prunes app 1's rule while preserving app 2's rule.
    const pruned = applyBotUpdates(edited, {
      larkApps: [{ appId: 'cli_testapp00000002', region: 'lark' }]
    })
    expect(pruned.larkGroupRegexTriggers).toEqual([
      {
        appId: 'cli_testapp00000002',
        chatId: 'oc_grp_b',
        chatName: 'Ops',
        ruleId: ruleIdB,
        enabled: true,
        pattern: 'incident'
      }
    ])

    const cleared = applyBotUpdates(pruned, {
      setLarkGroupRegexTrigger: {
        appId: 'cli_testapp00000002',
        chatId: 'oc_grp_b',
        rule: null
      }
    })
    expect(cleared.larkGroupRegexTriggers).toBeUndefined()
  })
})
