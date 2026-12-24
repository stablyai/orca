import { describe, expect, it } from 'vitest'
import { getAgentSessionOptionCatalog } from '../../../agent-session/options/agent-session-option-catalog'
import { createStructuredAgentSessionOptionState } from '../../../agent-session/options/structured-agent-session-options'
import { structuredAgentSessionOptionView } from '../../../agent-session/options/view/structured-agent-session-option-view'
import { agentPickerChoiceSeeds } from '../../../agent-launch/picker/agent-launch-picker-defaults'
import {
  applyNativeChatSessionOptionSettingsMutation,
  explicitStructuredLaunchSeedOptions,
  parseStructuredLaunchSeedOptions,
  structuredLaunchModelSeedOptions,
  structuredLaunchSeedOptions
} from './native-chat-session-option-defaults'

it('leaves legacy Codex picks dormant, including old effort for a newly picked model', () => {
  const legacy = { model: 'retired', valuesByModel: { current: { effort: 'low' } } }
  const settings = { nativeChatSessionOptions: { codex: legacy } }
  expect(structuredLaunchSeedOptions(settings, 'codex', 'chat')).toEqual({ permissionMode: 'ask' })
  const saved = applyNativeChatSessionOptionSettingsMutation(settings.nativeChatSessionOptions, {
    type: 'apply-picks',
    agent: 'codex',
    picks: [{ modelId: 'current', optionId: 'model', value: 'current' }]
  })
  const reloaded = { nativeChatSessionOptions: saved ?? undefined }
  expect(saved?.codex).toMatchObject(legacy)
  expect(agentPickerChoiceSeeds('codex', reloaded, 'chat').structured.model).toBe('current')
  expect(structuredLaunchSeedOptions(reloaded, 'codex', 'chat')).toEqual({
    model: 'current',
    permissionMode: 'ask'
  })
  expect(agentPickerChoiceSeeds('codex', reloaded).structured.model).toBeUndefined()
})

it('keeps the last Codex pair across an independent utility launch and explicit model changes', () => {
  const pick = (model: string, effort: string) => [
    { modelId: model, optionId: 'model', value: model },
    { modelId: model, optionId: 'effort', value: effort }
  ]
  const settings = {
    nativeChatSessionOptions:
      applyNativeChatSessionOptionSettingsMutation(
        {},
        {
          type: 'apply-picks',
          agent: 'codex',
          picks: [
            ...pick('gpt-6-luna', 'low'),
            ...pick('gpt-6.3-astra', 'medium'),
            { modelId: 'utility', optionId: 'serviceTier', value: 'fast' }
          ]
        }
      ) ?? undefined
  }
  expect(structuredLaunchSeedOptions(settings, 'codex', 'configured')).toEqual({
    permissionMode: 'ask'
  })
  expect(structuredLaunchModelSeedOptions(settings, 'codex', { model: 'utility' })).toEqual({
    model: 'utility'
  })
  const seed = structuredLaunchSeedOptions(settings, 'codex', 'chat')
  const state = createStructuredAgentSessionOptionState(
    'codex',
    getAgentSessionOptionCatalog('codex')
  )
  expect(
    structuredAgentSessionOptionView(state, seed, { model: 'other' }).record.values.effort
  ).toBeUndefined()
  expect(seed).toEqual({
    model: 'gpt-6.3-astra',
    effort: 'medium',
    permissionMode: 'ask'
  })
  settings.nativeChatSessionOptions =
    applyNativeChatSessionOptionSettingsMutation(settings.nativeChatSessionOptions, {
      type: 'apply-picks',
      agent: 'codex',
      picks: [{ modelId: 'gpt-6-luna', optionId: 'model', value: 'gpt-6-luna' }]
    }) ?? undefined
  expect(structuredLaunchSeedOptions(settings, 'codex', 'chat')).toEqual({
    model: 'gpt-6-luna',
    effort: 'low',
    permissionMode: 'ask'
  })
})

it('round-trips Codex Fast and Standard for the same interactive model only', () => {
  const model = 'gpt-6.2-sol'
  const pick = (value: string) => ({ modelId: model, optionId: 'serviceTier', value })
  const unconfirmed = applyNativeChatSessionOptionSettingsMutation(undefined, {
    type: 'apply-picks',
    agent: 'codex',
    picks: [pick('priority')]
  })
  expect(
    structuredLaunchSeedOptions(
      { nativeChatSessionOptions: unconfirmed ?? undefined },
      'codex',
      'chat'
    )
  ).toEqual({ permissionMode: 'ask' })
  const fast = applyNativeChatSessionOptionSettingsMutation(unconfirmed, {
    type: 'apply-picks',
    agent: 'codex',
    picks: [{ modelId: model, optionId: 'model', value: model }]
  })
  const settings = { nativeChatSessionOptions: fast ?? undefined }
  expect(agentPickerChoiceSeeds('codex', settings, 'chat').structured).toEqual({
    model,
    options: {},
    rememberedServiceTier: 'priority',
    permissionMode: 'ask'
  })
  expect(structuredLaunchSeedOptions(settings, 'codex')).toEqual({ permissionMode: 'ask' })
  const standard = applyNativeChatSessionOptionSettingsMutation(fast, {
    type: 'apply-picks',
    agent: 'codex',
    picks: [pick('default')]
  })
  const reloaded = { nativeChatSessionOptions: standard ?? undefined }
  const preview = parseStructuredLaunchSeedOptions(
    structuredLaunchSeedOptions(reloaded, 'codex', 'chat'),
    'preview'
  )
  const state = createStructuredAgentSessionOptionState(
    'codex',
    getAgentSessionOptionCatalog('codex')
  )
  const shown = (picks: Record<string, string>) =>
    structuredAgentSessionOptionView(state, preview, picks).record.values.serviceTier?.value
  expect(shown({})).toBe('default')
  expect(shown({ model: 'other' })).toBeUndefined()
  expect(
    structuredLaunchSeedOptions(
      {
        ...reloaded,
        agentLaunchChoices: { codex: { model: 'other' } }
      },
      'codex',
      'chat'
    )
  ).toEqual({ model: 'other', permissionMode: 'ask' })
})

describe('other agents ignore remembered chat picks', () => {
  const rememberedChatPick = {
    claude: {
      model: 'claude-opus-4-6',
      valuesByModel: {
        'claude-opus-4-6': { effort: 'max', fastMode: true },
        'claude-sonnet-4-6': { effort: 'high', fastMode: true }
      }
    }
  }

  it('preserves Agent default when no model is configured in Settings > Agents', () => {
    const settings = {
      nativeChatPermissionMode: 'ask' as const,
      nativeChatSessionOptions: rememberedChatPick
    }

    expect(structuredLaunchSeedOptions(settings, 'claude')).toEqual({ permissionMode: 'ask' })
    expect(explicitStructuredLaunchSeedOptions(settings, 'claude')).toBeUndefined()
    expect(agentPickerChoiceSeeds('claude', settings).structured).toEqual({
      options: {},
      permissionMode: 'ask'
    })
  })

  it('preserves Settings > Agents model and default effort without leaking remembered options', () => {
    const settings = {
      nativeChatPermissionMode: 'full-access' as const,
      agentLaunchChoices: {
        claude: { model: 'claude-sonnet-4-6' }
      },
      nativeChatSessionOptions: rememberedChatPick
    }

    expect(structuredLaunchSeedOptions(settings, 'claude')).toEqual({
      model: 'claude-sonnet-4-6',
      permissionMode: 'full-access'
    })
    expect(explicitStructuredLaunchSeedOptions(settings, 'claude')).toEqual({
      model: 'claude-sonnet-4-6'
    })
    expect(agentPickerChoiceSeeds('claude', settings).structured).toEqual({
      model: 'claude-sonnet-4-6',
      options: {},
      permissionMode: 'full-access'
    })
  })

  it('preserves model-agnostic Settings > Agents effort without adopting a remembered model', () => {
    const settings = {
      agentLaunchChoices: {
        claude: { options: { effort: 'medium' } }
      },
      nativeChatSessionOptions: rememberedChatPick
    }

    expect(structuredLaunchSeedOptions(settings, 'claude')).toEqual({
      effort: 'medium',
      permissionMode: 'ask'
    })
    expect(explicitStructuredLaunchSeedOptions(settings, 'claude')).toEqual({ effort: 'medium' })
    expect(
      structuredLaunchModelSeedOptions(settings, 'claude', { model: 'claude-sonnet-4-6' })
    ).toEqual({
      model: 'claude-sonnet-4-6',
      effort: 'medium'
    })
  })
})
