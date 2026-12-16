import { describe, expect, it } from 'vitest'
import { agentPickerChoiceSeeds } from '../../../agent-launch/picker/agent-launch-picker-defaults'
import {
  explicitStructuredLaunchSeedOptions,
  structuredLaunchModelSeedOptions,
  structuredLaunchSeedOptions
} from './native-chat-session-option-defaults'

describe('structured launch seed defaults ignore remembered chat picks', () => {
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
