import { expect, it } from 'vitest'
import { BotSchema } from '../bot-types'
import { BotUpdate, applyBotUpdates } from '../rpc-contract/bots-params'
import { makeTestBot } from './core/bot.test-fixture'
import {
  BotHomeRotationSchema,
  BotHomeRotationPatch,
  HOME_ROTATION_OFF,
  homeRotationReason,
  patchedHomeRotationSetting
} from './bot-home-rotation'

it('merges explicit policy edits without reenabling a policy disabled by another writer', () => {
  const initial = { ...HOME_ROTATION_OFF, on: true, afterTurns: 100 }
  const disabled = patchedHomeRotationSetting(initial, { on: false })
  const checkpoint = patchedHomeRotationSetting(disabled, { saveOpenItems: true })
  expect(checkpoint).toEqual({ ...HOME_ROTATION_OFF, afterTurns: 100, saveOpenItems: true })
  expect(() => patchedHomeRotationSetting(undefined, { on: true })).toThrow()
})

it('persists an opt-in policy without enabling malformed or future policies on old records', () => {
  const bot = makeTestBot()
  const setting = { ...HOME_ROTATION_OFF, on: true, afterTurns: 100 }
  const update = BotUpdate.parse({ botId: bot.id, updates: { homeRotation: setting } })
  const saved = BotSchema.parse(JSON.parse(JSON.stringify(applyBotUpdates(bot, update.updates))))
  expect(saved.homeRotation?.setting).toEqual(setting)
  expect(saved.homeRotation?.since).toBeGreaterThan(0)
  expect(applyBotUpdates(saved, { homeRotation: null }).homeRotation).toBeUndefined()
  expect(
    BotSchema.parse({ ...bot, homeRotation: { setting: { on: true } } }).homeRotation
  ).toBeUndefined()
  expect(
    BotUpdate.safeParse({
      botId: bot.id,
      updates: { homeRotation: { ...HOME_ROTATION_OFF, on: true } }
    }).success
  ).toBe(false)
})

it('coalesces missed daily slots against the durable Home and keeps absent context unknown', () => {
  const before = new Date(2026, 11, 8, 12).getTime()
  const due = new Date(2026, 11, 9, 3).getTime()
  const policy = BotHomeRotationSchema.parse({
    setting: {
      ...HOME_ROTATION_OFF,
      on: true,
      dailyAt: '03:00',
      afterTurns: 100,
      contextTokens: 200_000
    },
    since: before
  })
  expect(homeRotationReason(policy, before, 99, null, due - 1)).toBeNull()
  expect(homeRotationReason(policy, before, 99, null, due)).toBe('daily')
  expect(homeRotationReason(policy, due, 0, null, due + 60_000)).toBeNull()
  expect(homeRotationReason({ ...policy, since: due }, before, 0, null, due)).toBeNull()
  expect(homeRotationReason(policy, due, 100, null, due + 60_000)).toBe('turns')
  expect(
    homeRotationReason(
      policy,
      due,
      99,
      { used: { kind: 'unknown', capturedAt: due } },
      due + 60_000
    )
  ).toBeNull()
  expect(
    homeRotationReason(
      policy,
      due,
      99,
      {
        used: {
          kind: 'estimate',
          capturedAt: due,
          usage: {
            inputTokens: 100_000,
            cacheReadInputTokens: 100_000,
            cacheCreationInputTokens: 0,
            outputTokens: 10_000
          }
        }
      },
      due + 60_000
    )
  ).toBe('context')
})

it('preserves deferred daily slots across unrelated edits and rearms only a changed schedule or enable', () => {
  const since = new Date(2026, 11, 8, 12).getTime()
  const now = new Date(2026, 11, 9, 3, 5).getTime()
  const setting = { ...HOME_ROTATION_OFF, on: true, dailyAt: '03:00' }
  const bot = { ...makeTestBot(), homeRotation: { setting, since } }
  const edited = applyBotUpdates(bot, { homeRotation: { ...setting, saveOpenItems: true } })
  expect(edited.homeRotation?.since).toBe(since)
  expect(homeRotationReason(edited.homeRotation!, since, 0, null, now)).toBe('daily')
  expect(applyBotUpdates(bot, { homeRotation: setting }).homeRotation?.since).toBe(since)
  expect(
    applyBotUpdates(bot, { homeRotation: { ...setting, dailyAt: '04:00' } }).homeRotation?.since
  ).toBeGreaterThan(since)
  const disabled = applyBotUpdates(bot, { homeRotation: { ...setting, on: false } })
  expect(applyBotUpdates(disabled, { homeRotation: setting }).homeRotation?.since).toBeGreaterThan(
    since
  )
})

it('loads old policies without adding defaults to partial edits', () => {
  const legacy = { ...HOME_ROTATION_OFF, on: true, afterTurns: 100 }
  const { summarizeContext: _absent, resumeInProgress: _noPickup, ...old } = legacy
  const stored = BotHomeRotationSchema.parse({ setting: old, since: 1 })
  expect(stored.setting.summarizeContext).toBe(false)
  expect(stored.setting.resumeInProgress).toBe(false)
  const optedIn = patchedHomeRotationSetting(stored.setting, { resumeInProgress: true })
  const olderEdit = BotHomeRotationPatch.parse({ saveOpenItems: true })
  expect(patchedHomeRotationSetting(optedIn, olderEdit).resumeInProgress).toBe(true)
  expect(BotHomeRotationPatch.parse({ saveOpenItems: true })).toEqual({ saveOpenItems: true })
  expect(
    patchedHomeRotationSetting({ ...legacy, summarizeContext: true }, { saveOpenItems: true })
      .summarizeContext
  ).toBe(true)
})
