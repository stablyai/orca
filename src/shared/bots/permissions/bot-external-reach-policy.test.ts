import { describe, expect, it } from 'vitest'
import type { Automation } from '../../automations/automation-definition'
import type { AutomationRun } from '../../automations/history/automation-run'
import { BotSchema } from '../core/bot-record-schemas'
import { makeTestBot } from '../core/bot.test-fixture'
import {
  automationConsumesExternalInput,
  botHasExternalAutomations,
  describeBotExternalReach,
  evaluateExternalReachAutoDowngrade,
  hasExternalReach,
  isExternalFullAccessRisk,
  resolveBotAutomationPermissionMode,
  resolveExistingChatAutomationPermission,
  resolveSafeApprovalPermissionMode
} from './bot-external-reach-policy'

const FULL_ACCESS_SETTINGS = { agentPermissionDefault: 'full-access' as const }
const ASK_SETTINGS = { agentPermissionDefault: 'ask' as const }

function unpinnedBot(overrides: Parameters<typeof makeTestBot>[0] = {}) {
  const { permissionMode: _dropped, ...rest } = makeTestBot({
    agent: 'claude',
    ...overrides
  })
  return rest
}

function makeAutomation(
  overrides: Partial<Pick<Automation, 'id' | 'enabled' | 'bot' | 'on' | 'launchPreferences'>> = {}
): Pick<Automation, 'id' | 'enabled' | 'bot' | 'on' | 'launchPreferences'> {
  return {
    id: 'auto-1',
    enabled: true,
    bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' },
    ...overrides
  }
}

describe('bot external reach detection', () => {
  it('detects every external connector, who-can-ask audience, and external automation source', () => {
    const privateBot = unpinnedBot()
    expect(hasExternalReach(privateBot)).toBe(false)
    expect(describeBotExternalReach(privateBot)).toEqual({
      hasExternalReach: false,
      hasExternalConnector: false,
      hasWhoCanAskOthers: false,
      hasExternalAutomations: false,
      sources: []
    })

    expect(
      describeBotExternalReach(unpinnedBot({ slackApps: [{ appId: 'A1', teamId: 'T1' }] })).sources
    ).toEqual(['slack'])
    expect(
      describeBotExternalReach(
        unpinnedBot({ linearWorkspaces: [{ workspaceId: 'W1', workspaceName: 'Acme' }] })
      ).sources
    ).toEqual(['linear'])
    expect(describeBotExternalReach(unpinnedBot({ github: {} })).sources).toEqual(['github'])
    expect(
      describeBotExternalReach(
        unpinnedBot({ discordServers: [{ guildId: '123456789012345678', guildName: 'Ops' }] })
      ).sources
    ).toEqual(['discord'])
    expect(
      describeBotExternalReach(
        unpinnedBot({
          teamsCompanies: [
            { companyId: '11111111-1111-4111-8111-111111111111', state: 'installed', since: 1 }
          ]
        })
      ).sources
    ).toEqual(['teams'])
    expect(
      describeBotExternalReach(
        unpinnedBot({ telegramBots: [{ telegramBotId: '12345', botUsername: 'opsbot' }] })
      ).sources
    ).toEqual(['telegram'])
    expect(
      describeBotExternalReach(unpinnedBot({ larkApps: [{ appId: 'cli_123', region: 'lark' }] }))
        .sources
    ).toEqual(['lark'])
    expect(
      describeBotExternalReach(
        unpinnedBot({ pluginAccounts: [{ id: 'acc-1', pluginKey: 'wecom', appName: 'WeCom' }] })
      ).sources
    ).toEqual(['plugin'])
    expect(describeBotExternalReach(unpinnedBot({ google: true })).sources).toEqual(['google'])
    expect(describeBotExternalReach(privateBot, { imessageConnected: true }).sources).toEqual([
      'imessage'
    ])
    expect(
      describeBotExternalReach(
        unpinnedBot({ members: [{ id: 'U2', name: 'Sam', source: 'slack', workspaceId: 'T1' }] })
      ).sources
    ).toEqual(['who-can-ask'])
    expect(
      describeBotExternalReach(
        unpinnedBot({
          shares: [{ kind: 'invite', shareId: 's1', email: 'teammate@example.com', addedAt: 1 }]
        })
      ).sources
    ).toEqual(['who-can-ask'])
    // Declined shares do not grant external reach.
    expect(
      hasExternalReach(
        unpinnedBot({
          shares: [
            {
              kind: 'account',
              shareId: 's2',
              accountId: 'acct-1',
              email: 'declined@example.com',
              addedAt: 1,
              declinedAt: 2
            }
          ]
        })
      )
    ).toBe(false)
    expect(describeBotExternalReach(privateBot, { hasExternalAutomations: true }).sources).toEqual([
      'automation'
    ])
    expect(
      describeBotExternalReach(
        unpinnedBot({ hostExternalReach: { externalAutomations: true, imessage: true } })
      ).sources
    ).toEqual(['imessage', 'automation'])
  })

  it('identifies external-input automations including webhooks, gmail, calendar, and connector triggers', () => {
    const cronOnly = makeAutomation()
    expect(automationConsumesExternalInput(cronOnly)).toBe(false)

    const webhookAuto = makeAutomation({
      on: [{ id: 'webhook:hook-1', source: 'webhook', event: 'call', rev: 1 }]
    })
    const gmailAuto = makeAutomation({
      on: [{ id: 'gmail-1', source: 'gmail', event: 'new_email' }]
    })
    const pausedWebhook = makeAutomation({
      enabled: false,
      on: [{ id: 'webhook:hook-2', source: 'webhook', event: 'call', rev: 1 }]
    })
    expect(automationConsumesExternalInput(webhookAuto)).toBe(true)
    expect(automationConsumesExternalInput(gmailAuto)).toBe(true)
    expect(botHasExternalAutomations('bot-1', [cronOnly, pausedWebhook])).toBe(false)
    expect(botHasExternalAutomations('bot-1', [cronOnly, gmailAuto])).toBe(true)
    const eventRun: Pick<AutomationRun, 'event'> = {
      event: {
        triggerId: 'gmail-1',
        source: 'gmail',
        event: 'new_email',
        key: 'msg-1',
        occurredAt: 100
      }
    }
    expect(automationConsumesExternalInput(cronOnly, eventRun)).toBe(true)
  })
})

describe('safe approval mode resolution', () => {
  it('maps approval-capable agents to ask and returns null for no-approval agents', () => {
    expect(resolveSafeApprovalPermissionMode('claude')).toBe('ask')
    expect(resolveSafeApprovalPermissionMode('codex')).toBe('ask')
    expect(resolveSafeApprovalPermissionMode('cursor')).toBe('ask')
    expect(resolveSafeApprovalPermissionMode('custom-acp', ['auto', 'full-access'])).toBe('auto')
    expect(resolveSafeApprovalPermissionMode('pi')).toBeNull()
    expect(resolveSafeApprovalPermissionMode('aug')).toBeNull()
  })
})

describe('P1 auto-downgrade on external attach and one-time notice', () => {
  it('auto-downgrades a bot inheriting Full access when its first external connector is attached', () => {
    const before = unpinnedBot({ agent: 'codex' })
    const after = { ...before, google: true }
    const result = evaluateExternalReachAutoDowngrade({
      previous: before,
      next: after,
      settings: FULL_ACCESS_SETTINGS,
      now: 1700000000000
    })
    expect(result).toEqual({
      downgraded: true,
      permissionMode: 'ask',
      allowExternalFullAccess: undefined,
      externalReachAutoDowngradeNotice: {
        at: 1700000000000,
        previousMode: 'full-access',
        reason: 'connector'
      },
      pendingAutoDowngradePermissionSync: true
    })
  })

  it('auto-downgrades a bot pinned to Full access when opened to other askers or external automations', () => {
    const before = makeTestBot({ agent: 'claude', permissionMode: 'full-access' })
    const withMember = {
      ...before,
      members: [{ id: 'U9', name: 'Alex', source: 'slack', workspaceId: 'T1' }]
    }
    expect(
      evaluateExternalReachAutoDowngrade({
        previous: before,
        next: withMember,
        settings: ASK_SETTINGS,
        now: 10
      })
    ).toEqual({
      downgraded: true,
      permissionMode: 'ask',
      allowExternalFullAccess: undefined,
      externalReachAutoDowngradeNotice: {
        at: 10,
        previousMode: 'full-access',
        reason: 'who-can-ask'
      },
      pendingAutoDowngradePermissionSync: true
    })

    expect(
      evaluateExternalReachAutoDowngrade({
        previous: before,
        next: before,
        settings: ASK_SETTINGS,
        previousContext: { hasExternalAutomations: false },
        nextContext: { hasExternalAutomations: true },
        now: 20
      })
    ).toEqual({
      downgraded: true,
      permissionMode: 'ask',
      allowExternalFullAccess: undefined,
      externalReachAutoDowngradeNotice: {
        at: 20,
        previousMode: 'full-access',
        reason: 'automation'
      },
      pendingAutoDowngradePermissionSync: true
    })
  })

  it('defaults a newly created bot with external reach to ask unless Full access was explicitly chosen', () => {
    const created = unpinnedBot({ agent: 'claude', github: {} })
    expect(
      evaluateExternalReachAutoDowngrade({
        previous: null,
        next: created,
        settings: FULL_ACCESS_SETTINGS,
        now: 30
      })
    ).toEqual({
      downgraded: true,
      permissionMode: 'ask',
      allowExternalFullAccess: undefined,
      externalReachAutoDowngradeNotice: {
        at: 30,
        previousMode: 'full-access',
        reason: 'connector'
      }
    })

    expect(
      evaluateExternalReachAutoDowngrade({
        previous: null,
        next: { ...created, permissionMode: 'full-access' },
        explicitPermissionMode: 'full-access',
        settings: FULL_ACCESS_SETTINGS,
        now: 30
      })
    ).toEqual({
      downgraded: false,
      permissionMode: 'full-access',
      allowExternalFullAccess: true,
      externalReachAutoDowngradeNotice: undefined
    })
  })

  it('auto-downgrades custom ACP bots with declared Ask and Full access modes on first external attach', () => {
    const customSettings = {
      agentPermissionDefault: 'full-access' as const,
      customAcpAgents: [
        {
          id: 'custom-acp',
          name: 'Custom ACP',
          command: 'custom-acp',
          args: [],
          permissionModes: { ask: 'ask', 'full-access': 'yolo' }
        }
      ]
    }
    const unpinnedCustom = unpinnedBot({ agent: 'custom-acp' })
    expect(
      evaluateExternalReachAutoDowngrade({
        previous: unpinnedCustom,
        next: { ...unpinnedCustom, google: true },
        settings: customSettings,
        now: 40
      })
    ).toEqual({
      downgraded: true,
      permissionMode: 'ask',
      allowExternalFullAccess: undefined,
      externalReachAutoDowngradeNotice: {
        at: 40,
        previousMode: 'full-access',
        reason: 'connector'
      },
      pendingAutoDowngradePermissionSync: true
    })

    const pinnedCustom = makeTestBot({ agent: 'custom-acp', permissionMode: 'full-access' })
    expect(
      evaluateExternalReachAutoDowngrade({
        previous: pinnedCustom,
        next: { ...pinnedCustom, google: true },
        settings: customSettings,
        now: 50
      })
    ).toEqual({
      downgraded: true,
      permissionMode: 'ask',
      allowExternalFullAccess: undefined,
      externalReachAutoDowngradeNotice: {
        at: 50,
        previousMode: 'full-access',
        reason: 'connector'
      },
      pendingAutoDowngradePermissionSync: true
    })
    // Attaching the first external connector while also resetting permissionMode to Default (`null`)
    // clears any opt-in and continues gain evaluation, auto-downgrading under a Full-access default.
    const pinnedPrivate = makeTestBot({ agent: 'claude', permissionMode: 'full-access' })
    const resetAndExternal = { ...unpinnedBot({ agent: 'claude' }), google: true }
    expect(
      evaluateExternalReachAutoDowngrade({
        previous: pinnedPrivate,
        next: resetAndExternal,
        explicitPermissionMode: null,
        settings: FULL_ACCESS_SETTINGS,
        now: 60
      })
    ).toEqual({
      downgraded: true,
      permissionMode: 'ask',
      allowExternalFullAccess: undefined,
      externalReachAutoDowngradeNotice: {
        at: 60,
        previousMode: 'full-access',
        reason: 'connector'
      },
      pendingAutoDowngradePermissionSync: true
    })
  })

  it('leaves non-external bots, already-safe bots, legacy external bots, and no-approval agents unchanged', () => {
    const nonExternal = unpinnedBot({ agent: 'claude' })
    const renamedNonExternal = { ...nonExternal, name: 'Renamed' }
    expect(
      evaluateExternalReachAutoDowngrade({
        previous: nonExternal,
        next: renamedNonExternal,
        settings: FULL_ACCESS_SETTINGS
      })
    ).toEqual({
      downgraded: false,
      permissionMode: undefined,
      allowExternalFullAccess: undefined,
      externalReachAutoDowngradeNotice: undefined
    })

    const alreadyAsk = makeTestBot({ agent: 'claude', permissionMode: 'ask' })
    expect(
      evaluateExternalReachAutoDowngrade({
        previous: alreadyAsk,
        next: { ...alreadyAsk, github: {} },
        settings: FULL_ACCESS_SETTINGS
      })
    ).toEqual({
      downgraded: false,
      permissionMode: 'ask',
      allowExternalFullAccess: undefined,
      externalReachAutoDowngradeNotice: undefined
    })

    // Existing legacy bot already externally facing before upgrade is NOT silently downgraded on unrelated edits.
    const legacyExternal = makeTestBot({
      agent: 'claude',
      permissionMode: 'full-access',
      github: {}
    })
    const renamedLegacyExternal = { ...legacyExternal, name: 'Still Full Access' }
    expect(
      evaluateExternalReachAutoDowngrade({
        previous: legacyExternal,
        next: renamedLegacyExternal,
        settings: FULL_ACCESS_SETTINGS
      })
    ).toEqual({
      downgraded: false,
      permissionMode: 'full-access',
      allowExternalFullAccess: undefined,
      externalReachAutoDowngradeNotice: undefined
    })

    // No-approval agents (pi, aug) have no approval mode to downgrade into.
    const piBefore = unpinnedBot({ agent: 'pi' })
    expect(
      evaluateExternalReachAutoDowngrade({
        previous: piBefore,
        next: { ...piBefore, google: true },
        settings: FULL_ACCESS_SETTINGS
      })
    ).toEqual({
      downgraded: false,
      permissionMode: undefined,
      allowExternalFullAccess: undefined,
      externalReachAutoDowngradeNotice: undefined
    })
  })
})

describe('P2 external full-access risk detection and notice dismissal', () => {
  it('flags bots combining external reach with effective Full access and clears once safe or private', () => {
    const externalDefault = unpinnedBot({ agent: 'claude', github: {} })
    expect(isExternalFullAccessRisk(externalDefault, { settings: FULL_ACCESS_SETTINGS })).toBe(true)
    expect(isExternalFullAccessRisk(externalDefault, { settings: ASK_SETTINGS })).toBe(false)
    expect(
      isExternalFullAccessRisk(
        { ...externalDefault, permissionMode: 'ask' },
        { settings: FULL_ACCESS_SETTINGS }
      )
    ).toBe(false)
    expect(
      isExternalFullAccessRisk(
        { ...externalDefault, github: null },
        { settings: FULL_ACCESS_SETTINGS }
      )
    ).toBe(false)
    // No-approval agents with external reach are always flagged.
    expect(
      isExternalFullAccessRisk(unpinnedBot({ agent: 'pi', google: true }), {
        settings: ASK_SETTINGS
      })
    ).toBe(true)
  })

  it('dismisses the one-time notice without altering permission mode', () => {
    const downgraded = makeTestBot({
      agent: 'claude',
      permissionMode: 'ask',
      google: true,
      externalReachAutoDowngradeNotice: {
        at: 100,
        previousMode: 'full-access',
        reason: 'connector'
      }
    })
    expect(
      evaluateExternalReachAutoDowngrade({
        previous: downgraded,
        next: downgraded,
        dismissNotice: true,
        settings: FULL_ACCESS_SETTINGS
      })
    ).toEqual({
      downgraded: false,
      permissionMode: 'ask',
      allowExternalFullAccess: undefined,
      externalReachAutoDowngradeNotice: undefined
    })
  })
})

describe('P4 explicit opt-in escape hatch and reset semantics', () => {
  it('persists opt-in on explicit Full access, survives additional connectors, and resets on ask or full removal', () => {
    const downgraded = makeTestBot({
      agent: 'claude',
      permissionMode: 'ask',
      slackApps: [{ appId: 'A1', teamId: 'T1' }],
      externalReachAutoDowngradeNotice: {
        at: 100,
        previousMode: 'full-access',
        reason: 'connector'
      }
    })

    // Owner explicitly opts back into Full access.
    const optedIn = evaluateExternalReachAutoDowngrade({
      previous: downgraded,
      next: { ...downgraded, permissionMode: 'full-access' },
      explicitPermissionMode: 'full-access',
      settings: FULL_ACCESS_SETTINGS
    })
    expect(optedIn).toEqual({
      downgraded: false,
      permissionMode: 'full-access',
      allowExternalFullAccess: true,
      externalReachAutoDowngradeNotice: undefined
    })

    // Attaching a second connector does not fight the explicit opt-in.
    const optedInBot = {
      ...downgraded,
      permissionMode: optedIn.permissionMode,
      allowExternalFullAccess: optedIn.allowExternalFullAccess,
      externalReachAutoDowngradeNotice: optedIn.externalReachAutoDowngradeNotice
    }
    expect(
      evaluateExternalReachAutoDowngrade({
        previous: optedInBot,
        next: { ...optedInBot, github: {} },
        settings: FULL_ACCESS_SETTINGS
      })
    ).toEqual({
      downgraded: false,
      permissionMode: 'full-access',
      allowExternalFullAccess: true,
      externalReachAutoDowngradeNotice: undefined
    })

    // Switching back to Ask clears allowExternalFullAccess.
    const switchedBack = evaluateExternalReachAutoDowngrade({
      previous: optedInBot,
      next: { ...optedInBot, permissionMode: 'ask' },
      explicitPermissionMode: 'ask',
      settings: FULL_ACCESS_SETTINGS
    })
    expect(switchedBack.allowExternalFullAccess).toBeUndefined()

    // Removing all external reach clears allowExternalFullAccess so a future attach downgrades again.
    const stripped = evaluateExternalReachAutoDowngrade({
      previous: optedInBot,
      next: { ...optedInBot, slack: null, slackApps: [] },
      settings: FULL_ACCESS_SETTINGS
    })
    expect(stripped).toEqual({
      downgraded: false,
      permissionMode: 'full-access',
      allowExternalFullAccess: undefined,
      externalReachAutoDowngradeNotice: undefined
    })
    const strippedBot = {
      ...optedInBot,
      slack: null,
      slackApps: [],
      allowExternalFullAccess: stripped.allowExternalFullAccess
    }
    expect(
      evaluateExternalReachAutoDowngrade({
        previous: strippedBot,
        next: { ...strippedBot, google: true },
        settings: FULL_ACCESS_SETTINGS,
        now: 500
      })
    ).toEqual({
      downgraded: true,
      permissionMode: 'ask',
      allowExternalFullAccess: undefined,
      externalReachAutoDowngradeNotice: {
        at: 500,
        previousMode: 'full-access',
        reason: 'connector'
      },
      pendingAutoDowngradePermissionSync: true
    })
  })
})

describe('P3 bot automation permission ceiling (new conversations and existing chats)', () => {
  it('never silently switches pre-existing Full-access bots on event runs and never lets automation permissions exceed the bot setting', () => {
    const legacyFullAccessBot = makeTestBot({
      agent: 'claude',
      permissionMode: 'full-access',
      google: true
    })
    const defaultFullAccessBot = unpinnedBot({ agent: 'codex', google: true })
    const askBot = makeTestBot({ agent: 'claude', permissionMode: 'ask', google: true })
    const acceptEditsBot = makeTestBot({
      agent: 'claude',
      permissionMode: 'accept-edits',
      google: true
    })
    const webhookAutomation = makeAutomation({
      on: [{ id: 'webhook:h1', source: 'webhook', event: 'call', rev: 1 }]
    })
    const gmailAutomation = makeAutomation({
      on: [{ id: 'gmail-1', source: 'gmail', event: 'new_email' }]
    })

    // Point 1: Pre-existing Full-access bots (missing allowExternalFullAccess) keep their mode on event runs.
    expect(
      resolveBotAutomationPermissionMode({
        bot: legacyFullAccessBot,
        automation: webhookAutomation,
        settings: FULL_ACCESS_SETTINGS
      })
    ).toBe('full-access')
    expect(
      resolveBotAutomationPermissionMode({
        bot: defaultFullAccessBot,
        automation: gmailAutomation,
        settings: FULL_ACCESS_SETTINGS
      })
    ).toBeUndefined()

    // Once a bot is on Ask (e.g. auto-downgraded when gaining external reach), runs use Ask.
    expect(
      resolveBotAutomationPermissionMode({
        bot: askBot,
        automation: webhookAutomation,
        settings: FULL_ACCESS_SETTINGS
      })
    ).toBe('ask')

    // Point 2: An automation's own saved permission can never be wider than its bot's setting.
    expect(
      resolveBotAutomationPermissionMode({
        bot: askBot,
        automation: makeAutomation({
          launchPreferences: { permissionMode: 'full-access' }
        }),
        settings: FULL_ACCESS_SETTINGS
      })
    ).toBe('ask')
    expect(
      resolveBotAutomationPermissionMode({
        bot: askBot,
        automation: makeAutomation({
          launchPreferences: { permissionMode: 'accept-edits' }
        }),
        settings: FULL_ACCESS_SETTINGS
      })
    ).toBe('ask')
    expect(
      resolveBotAutomationPermissionMode({
        bot: askBot,
        automation: makeAutomation({
          launchPreferences: { permissionMode: 'own' }
        }),
        settings: FULL_ACCESS_SETTINGS
      })
    ).toBe('ask')
    expect(
      resolveBotAutomationPermissionMode({
        bot: acceptEditsBot,
        automation: makeAutomation({
          launchPreferences: { permissionMode: 'full-access' }
        }),
        settings: FULL_ACCESS_SETTINGS
      })
    ).toBe('accept-edits')

    // Narrowing an automation below a Full-access bot's setting is still honored.
    expect(
      resolveBotAutomationPermissionMode({
        bot: legacyFullAccessBot,
        automation: makeAutomation({
          on: [{ id: 'webhook:h1', source: 'webhook', event: 'call', rev: 1 }],
          launchPreferences: { permissionMode: 'ask' }
        }),
        settings: FULL_ACCESS_SETTINGS
      })
    ).toBe('ask')
  })

  it('enforces the same permission ceiling on existing chats without silently downgrading pre-existing Full-access bots', () => {
    const askBot = makeTestBot({ agent: 'claude', permissionMode: 'ask' })
    const legacyFullAccessBot = makeTestBot({
      agent: 'claude',
      permissionMode: 'full-access',
      google: true
    })
    const customSettings = {
      agentPermissionDefault: 'full-access' as const,
      customAcpAgents: [
        {
          id: 'custom-acp',
          name: 'Custom ACP',
          command: 'custom-acp',
          args: [],
          permissionModes: { ask: 'ask', 'full-access': 'yolo' }
        }
      ]
    }
    const customAskBot = makeTestBot({ agent: 'custom-acp', permissionMode: 'ask' })

    // Ask bot targeting an existing Full-access side chat must switch it to Ask (even on non-external runs).
    expect(
      resolveExistingChatAutomationPermission({
        bot: askBot,
        chatAgent: 'claude',
        chatPermissionMode: 'full-access',
        settings: FULL_ACCESS_SETTINGS
      })
    ).toBe('ask')

    // An automation saved with full-access on an Ask bot still enforces Ask on an existing Full-access chat.
    expect(
      resolveExistingChatAutomationPermission({
        bot: askBot,
        chatAgent: 'claude',
        chatPermissionMode: 'full-access',
        explicitPermissionMode: 'full-access',
        settings: FULL_ACCESS_SETTINGS
      })
    ).toBe('ask')

    // Pre-existing legacy Full-access bot (allowExternalFullAccess undefined) is NOT silently downgraded on existing chats.
    expect(
      resolveExistingChatAutomationPermission({
        bot: legacyFullAccessBot,
        chatAgent: 'claude',
        chatPermissionMode: 'full-access',
        settings: FULL_ACCESS_SETTINGS
      })
    ).toBeNull()

    // Full-access bot with an automation narrowed to Ask switches an existing Full-access or Accept-edits chat to Ask.
    expect(
      resolveExistingChatAutomationPermission({
        bot: legacyFullAccessBot,
        chatAgent: 'claude',
        chatPermissionMode: 'full-access',
        explicitPermissionMode: 'ask',
        settings: FULL_ACCESS_SETTINGS
      })
    ).toBe('ask')
    expect(
      resolveExistingChatAutomationPermission({
        bot: legacyFullAccessBot,
        chatAgent: 'claude',
        chatPermissionMode: 'accept-edits',
        explicitPermissionMode: 'ask',
        settings: FULL_ACCESS_SETTINGS
      })
    ).toBe('ask')

    // Cross-agent agentSetup (e.g. codex run on a claude bot inheriting ask) never widens past the bot's ceiling.
    const claudeInheritedAsk = unpinnedBot({ agent: 'claude' })
    const codexOverrideRun = unpinnedBot({ agent: 'codex' })
    expect(
      resolveBotAutomationPermissionMode({
        bot: codexOverrideRun,
        ceilingBot: claudeInheritedAsk,
        settings: {
          agentPermissionDefault: 'full-access',
          agentPermissionOverrides: { claude: 'ask' }
        }
      })
    ).toBe('ask')

    // Argument-backed Ask choice overrides stale Full-access launchPreferences and works argument-only too.
    expect(
      resolveBotAutomationPermissionMode({
        bot: legacyFullAccessBot,
        automation: {
          agentId: 'claude',
          agentArgs: '--permission-mode default',
          launchPreferences: { permissionMode: 'full-access' }
        },
        settings: FULL_ACCESS_SETTINGS
      })
    ).toBe('ask')
    expect(
      resolveBotAutomationPermissionMode({
        bot: legacyFullAccessBot,
        automation: {
          agentId: 'claude',
          agentArgs: '--permission-mode default'
        },
        settings: FULL_ACCESS_SETTINGS
      })
    ).toBe('ask')

    // Already-safe existing chat needs no change.
    expect(
      resolveExistingChatAutomationPermission({
        bot: askBot,
        chatAgent: 'claude',
        chatPermissionMode: 'ask',
        settings: FULL_ACCESS_SETTINGS
      })
    ).toBeNull()

    // Custom ACP bot on Ask targeting a Full-access custom ACP chat enforces Ask with declaredModes.
    expect(
      resolveExistingChatAutomationPermission({
        bot: customAskBot,
        chatAgent: 'custom-acp',
        chatPermissionMode: 'full-access',
        settings: customSettings,
        declaredModes: ['ask', 'full-access'],
        botDeclaredModes: ['ask', 'full-access']
      })
    ).toBe('ask')

    // Ask bot targeting a chat on a no-approval agent reports unsupported so delivery can be refused.
    expect(
      resolveExistingChatAutomationPermission({
        bot: askBot,
        chatAgent: 'pi',
        chatPermissionMode: 'full-access',
        settings: FULL_ACCESS_SETTINGS
      })
    ).toBe('unsupported')

    // Removing external reach clears opt-in and notice but preserves pendingAutoDowngradePermissionSync.
    const pendingAsk = makeTestBot({
      agent: 'claude',
      permissionMode: 'ask',
      google: true,
      pendingAutoDowngradePermissionSync: true,
      externalReachAutoDowngradeNotice: { at: 1, previousMode: 'full-access', reason: 'connector' }
    })
    const afterDisconnect = evaluateExternalReachAutoDowngrade({
      previous: pendingAsk,
      next: { ...pendingAsk, google: false },
      settings: FULL_ACCESS_SETTINGS
    })
    expect(afterDisconnect.externalReachAutoDowngradeNotice).toBeUndefined()
    expect(afterDisconnect.pendingAutoDowngradePermissionSync).toBe(true)
    expect(
      evaluateExternalReachAutoDowngrade({
        previous: pendingAsk,
        next: { ...pendingAsk, google: false, permissionMode: 'full-access' },
        explicitPermissionMode: 'full-access',
        settings: FULL_ACCESS_SETTINGS
      }).pendingAutoDowngradePermissionSync
    ).toBeUndefined()
  })
})

describe('backward-compatible persisted Bot schema parsing', () => {
  it('parses legacy bot records without new fields and salvages malformed optional fields', () => {
    const legacy = makeTestBot({ agent: 'claude', permissionMode: 'full-access' })
    const parsedLegacy = BotSchema.safeParse(legacy)
    expect(parsedLegacy.success).toBe(true)
    if (parsedLegacy.success) {
      expect(parsedLegacy.data.allowExternalFullAccess).toBeUndefined()
      expect(parsedLegacy.data.externalReachAutoDowngradeNotice).toBeUndefined()
      expect(parsedLegacy.data.hostExternalReach).toBeUndefined()
    }

    const malformed = {
      ...legacy,
      allowExternalFullAccess: 'yes',
      externalReachAutoDowngradeNotice: { at: -1, reason: 'unknown' },
      hostExternalReach: 'bad'
    }
    const parsedMalformed = BotSchema.safeParse(malformed)
    expect(parsedMalformed.success).toBe(true)
    if (parsedMalformed.success) {
      expect(parsedMalformed.data.allowExternalFullAccess).toBeUndefined()
      expect(parsedMalformed.data.externalReachAutoDowngradeNotice).toBeUndefined()
      expect(parsedMalformed.data.hostExternalReach).toBeUndefined()
    }
  })
})
