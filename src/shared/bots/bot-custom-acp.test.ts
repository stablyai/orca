import { describe, expect, it } from 'vitest'
import {
  BotAgentSchema,
  BotSchema,
  isBotAgent,
  isBuiltinBotAgent,
  isCustomBotAgentId
} from '../bot-types'
import {
  botAgentAvailability,
  botAgentChoices,
  botAgentsNotRunnable,
  hostNewChatAgents,
  newBotAgent,
  type BotAgentMenuModel
} from './bot-agent-choices'
import { BotGroupRemoteMemberSchema, BotGroupTurnSchema } from './bot-group-schema'
import { BOT_PACKAGE_SCHEMA_VERSION, BotPackageV1Schema } from './bot-package'
import { applyAutomationLaunchSetupPatch } from '../automations/launch/automation-launch-setup'
import { AutomationAgentId } from '../rpc-contract/automations/automation-selector-params'
import { LOCAL_EXECUTION_HOST_ID } from '../execution-host/execution-host'

const CUSTOM_AGENT = 'custom-acp-chatgpt-dot' as const

function settledModel(
  customAgents?: Extract<BotAgentMenuModel, { state: 'settled' }>['customAgents']
): Extract<BotAgentMenuModel, { state: 'settled' }> {
  return {
    state: 'settled',
    rows: [
      { kind: 'chat', agent: 'claude' },
      { kind: 'chat', agent: 'codex' }
    ],
    ...(customAgents ? { customAgents } : {}),
    detection: { detectedIds: ['claude', 'codex'] }
  }
}

describe('custom ACP bot schema and agent choices', () => {
  it('accepts valid custom-acp-* ids in BotAgentSchema, BotSchema, group turns and automation ids', () => {
    expect(BotAgentSchema.safeParse(CUSTOM_AGENT).success).toBe(true)
    expect(BotAgentSchema.safeParse('custom-acp-agent-1').success).toBe(true)
    expect(BotAgentSchema.safeParse('custom-acp-').success).toBe(false)
    expect(BotAgentSchema.safeParse('custom-acp-agent_1').success).toBe(false)
    expect(BotAgentSchema.safeParse('custom-acp-Bad Caps').success).toBe(false)
    expect(BotAgentSchema.safeParse('not-a-real-agent').success).toBe(false)

    expect(isBotAgent(CUSTOM_AGENT)).toBe(true)
    expect(isCustomBotAgentId(CUSTOM_AGENT)).toBe(true)
    expect(isBuiltinBotAgent(CUSTOM_AGENT)).toBe(false)
    expect(isBuiltinBotAgent('codex')).toBe(true)

    expect(
      BotSchema.safeParse({
        id: 'bot-1',
        name: 'Dot',
        hostId: LOCAL_EXECUTION_HOST_ID,
        folder: 'dot',
        folderWorkspaceId: 'ws-1',
        agent: CUSTOM_AGENT,
        avatar: null,
        paused: false,
        notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
        members: [],
        slack: null,
        createdAt: 1,
        updatedAt: 1
      }).success
    ).toBe(true)

    expect(
      BotGroupTurnSchema.safeParse({
        operationId: 'op-1',
        botId: 'bot-1',
        botName: 'Dot',
        avatar: null,
        agent: CUSTOM_AGENT,
        sessionId: 'sess-1'
      }).success
    ).toBe(true)

    expect(
      BotGroupRemoteMemberSchema.safeParse({
        environmentId: 'env-1',
        botId: 'bot-1',
        chatSessionId: 'sess-1',
        computer: 'Workstation',
        joinedAfter: 0,
        name: 'Dot',
        avatar: null,
        agent: CUSTOM_AGENT
      }).success
    ).toBe(true)

    expect(AutomationAgentId.safeParse(CUSTOM_AGENT).success).toBe(true)
    expect(AutomationAgentId.safeParse('codex').success).toBe(true)
  })

  it('includes ready customAgents in botAgentChoices, hostNewChatAgents and availability', () => {
    const model = settledModel([
      { agent: CUSTOM_AGENT, label: 'ChatGPT Dot' },
      { agent: 'custom-acp-missing', label: 'Missing ACP', missing: true }
    ])

    expect(botAgentChoices(model, undefined, true)).toEqual(['claude', 'codex', CUSTOM_AGENT])
    expect(botAgentChoices(model, 'custom-acp-missing', true)).toEqual([
      'claude',
      'codex',
      CUSTOM_AGENT,
      'custom-acp-missing'
    ])
    expect(hostNewChatAgents(model)).toEqual([
      { agent: 'claude' },
      { agent: 'codex' },
      { agent: CUSTOM_AGENT, label: 'ChatGPT Dot' }
    ])

    expect(botAgentAvailability(CUSTOM_AGENT, model, [CUSTOM_AGENT])).toEqual({ kind: 'ready' })
    expect(botAgentAvailability('custom-acp-missing', model, [CUSTOM_AGENT])).toEqual({
      kind: 'unavailable',
      reason: 'not-installed'
    })
    expect(botAgentsNotRunnable(model)[CUSTOM_AGENT]).toBeUndefined()
    expect(botAgentsNotRunnable(model)['custom-acp-missing']).toBe('not-installed')
  })

  it('falls back to a runnable custom agent when no built-in priority matches', () => {
    expect(newBotAgent([CUSTOM_AGENT], undefined)).toBe(CUSTOM_AGENT)
  })

  it('accepts custom agent hints in BotPackageV1Schema and blank extraAgentArgs on custom automations', () => {
    const pkg = BotPackageV1Schema.safeParse({
      schemaVersion: BOT_PACKAGE_SCHEMA_VERSION,
      name: 'Dot',
      purpose: 'Local Dot bridge',
      agentHint: CUSTOM_AGENT,
      skills: [],
      tools: [],
      connectors: [],
      schedules: [],
      eventSuggestions: [],
      memory: []
    })
    expect(pkg.success).toBe(true)

    const cleaned = applyAutomationLaunchSetupPatch({
      agentId: CUSTOM_AGENT,
      extraAgentArgs: ''
    })
    expect(cleaned.extraAgentArgs).toBeUndefined()
    expect(() =>
      applyAutomationLaunchSetupPatch({
        agentId: CUSTOM_AGENT,
        extraAgentArgs: '--bad'
      })
    ).toThrow()
  })
})
