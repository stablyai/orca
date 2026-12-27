import { expect, it } from 'vitest'
import { createStructuredSessionSelectionController } from '../../../agent-session/options/selection/structured-agent-session-selection-operations'
import type { PersistedNativeChatSessionOptions } from '../native-chat-session-options'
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

it('keeps an accepted model when an effort-only edit settles before its grouped speed', async () => {
  let saved: PersistedNativeChatSessionOptions | null = { codex: { interactive: { model: 'a' } } }
  const grouped = Promise.withResolvers<void>()
  const controller = createStructuredSessionSelectionController(
    (picks) => {
      saved = applyNativeChatSessionOptionSettingsMutation(saved, {
        type: 'apply-picks',
        agent: 'codex',
        explicitSpeed: true,
        picks
      })
      if (picks.some((pick) => pick.optionId === 'model')) {
        grouped.resolve()
      }
    },
    undefined,
    'codex'
  )
  const optionOnly = { adoptsModel: false } as const
  const model = controller.issue('model', 'b', null)
  const speed = controller.issue('serviceTier', 'default', 'b', undefined, undefined, optionOnly)
  controller.settle(model, { kind: 'accepted', options: { model: 'b' } })
  const effort = controller.issue('effort', 'high', 'b', undefined, undefined, optionOnly)
  controller.settle(effort, { kind: 'accepted', options: { effort: 'high' } })
  controller.settle(speed, { kind: 'accepted', options: { serviceTier: 'default' } })
  await grouped.promise
  expect(
    structuredLaunchSeedOptions({ nativeChatSessionOptions: saved }, 'codex', 'chat')
  ).toMatchObject({ model: 'b', effort: 'high', serviceTier: 'default' })
})
