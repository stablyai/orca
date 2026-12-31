import { expect, it } from 'vitest'
import { savedEffectiveServiceTier } from '../../../agent-session/options/reconciliation/structured-agent-session-effective-tier'
import {
  applyNativeChatSessionOptionSettingsMutation,
  structuredLaunchRequestedOptions,
  structuredLaunchSeedOptions
} from './native-chat-session-option-defaults'

it('keeps a saved Fast pick across chat models without billing it over an explicit launch', () => {
  const edit = { type: 'apply-picks', agent: 'codex' } as const
  const saved = applyNativeChatSessionOptionSettingsMutation(undefined, {
    ...edit,
    explicitSpeed: true,
    fastServiceTier: 'priority',
    picks: [{ modelId: 'a', optionId: 'serviceTier', value: 'priority' }]
  })
  // A model switch on an older paired client also sent a synthetic Standard pick.
  const picks = [{ modelId: 'b', optionId: 'serviceTier', value: 'default' }]
  expect(applyNativeChatSessionOptionSettingsMutation(saved, { ...edit, picks })).toBeNull()
  const settings = { nativeChatSessionOptions: saved ?? undefined }
  const chat = { agent: 'codex', seed: structuredLaunchSeedOptions(settings, 'codex', 'chat') }
  const held = structuredLaunchRequestedOptions({ ...chat, held: { model: 'b' } })
  const models = [
    { id: 'a', isDefault: true, serviceTiers: [{ value: 'priority', label: 'Fast' }] },
    { id: 'b', isDefault: false, serviceTiers: [{ value: 'boost', label: 'Fast' }] }
  ]
  expect(savedEffectiveServiceTier(chat.seed ?? {}, models)).toBe('priority')
  expect(savedEffectiveServiceTier(held ?? {}, models)).toBe('boost')
  const launch = structuredLaunchRequestedOptions({ ...chat, explicit: { model: 'b' }, held: {} })
  expect(launch?.serviceTier).toBeUndefined()
  const configured = { ...settings, agentDefaultArgs: { codex: '-c service_tier=default' } }
  expect(structuredLaunchSeedOptions(configured, 'codex', 'chat')?.serviceTier).toBeUndefined()
})
