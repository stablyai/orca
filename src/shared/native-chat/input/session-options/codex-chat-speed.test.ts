import { expect, it } from 'vitest'
import {
  applyNativeChatSessionOptionSettingsMutation,
  structuredLaunchRequestedOptions,
  structuredLaunchSeedOptions
} from './native-chat-session-option-defaults'

it('keeps a saved Fast pick across chat models without billing it over an explicit launch', () => {
  const saved = applyNativeChatSessionOptionSettingsMutation(undefined, {
    type: 'apply-picks',
    agent: 'codex',
    explicitSpeed: true,
    picks: [{ modelId: 'a', optionId: 'serviceTier', value: 'priority' }]
  })
  // A model switch on an older paired client also sent a synthetic Standard pick.
  expect(
    applyNativeChatSessionOptionSettingsMutation(saved, {
      type: 'apply-picks',
      agent: 'codex',
      picks: [{ modelId: 'b', optionId: 'serviceTier', value: 'default' }]
    })
  ).toBeNull()
  const settings = { nativeChatSessionOptions: saved ?? undefined }
  const seed = structuredLaunchSeedOptions(settings, 'codex', 'chat')
  const chat = { agent: 'codex', seed }
  expect(structuredLaunchRequestedOptions({ ...chat, held: { model: 'b' } })).toEqual({
    model: 'b',
    serviceTier: 'priority'
  })
  const launch = structuredLaunchRequestedOptions({ ...chat, explicit: { model: 'b' }, held: {} })
  expect(launch?.serviceTier).toBeUndefined()
  const configured = { ...settings, agentDefaultArgs: { codex: '-c service_tier=default' } }
  expect(structuredLaunchSeedOptions(configured, 'codex', 'chat')?.serviceTier).toBeUndefined()
})
