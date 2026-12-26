import { describe, expect, it } from 'vitest'
import { makeTestBot } from './core/bot.test-fixture'
import { BotSchema } from './core/bot-record-schemas'
import {
  BotModelRelaySchema,
  MODEL_RELAY_DEFAULT_USAGE_LIMIT_COOLDOWN_MS,
  MODEL_RELAY_RATE_LIMIT_BASE_MS,
  botModelRelayChain,
  botModelRelayEffectiveSetup,
  botModelRelaySlotOfRun,
  nextModelRelaySlot,
  relayBackoffMs,
  type BotModelRelay
} from './bot-model-relay'
import {
  clearRelayCooldown,
  emptyRelayState,
  pushRelayHistory,
  relayHaltedActive,
  relaySwitchbackReady,
  withRelayCooldown
} from './bot-model-relay-state'

const relay: BotModelRelay = {
  enabled: true,
  backups: [
    {
      slot: 2,
      enabled: true,
      agent: 'antigravity',
      launch: { model: 'gemini-pro', options: { effort: 'high' } }
    },
    {
      slot: 3,
      enabled: true,
      agent: 'claude',
      launch: { model: 'opus', options: { effort: 'medium' } }
    }
  ]
}

describe('model relay chain schema and derivation', () => {
  it('keeps legacy bots unchanged and reads the relay field when present', () => {
    const legacy = makeTestBot({ agent: 'codex', launch: { model: 'gpt-6' } })
    expect(BotSchema.parse(legacy).modelRelay).toBeUndefined()
    const withRelay = BotSchema.parse({ ...legacy, modelRelay: relay })
    expect(withRelay.modelRelay).toEqual(relay)
    expect(withRelay.launch).toEqual({ model: 'gpt-6' })
    const malformed = BotSchema.parse({ ...legacy, modelRelay: { enabled: 'yes' } })
    expect(malformed.modelRelay).toBeUndefined()
    expect(malformed.agent).toBe('codex')
  })

  it('rejects duplicate slots and enabled backups without a model', () => {
    expect(
      BotModelRelaySchema.safeParse({
        enabled: true,
        backups: [
          { slot: 2, enabled: true, agent: 'claude', launch: { model: 'opus' } },
          { slot: 2, enabled: true, agent: 'codex', launch: { model: 'gpt-6' } }
        ]
      }).success
    ).toBe(false)
    expect(
      BotModelRelaySchema.safeParse({
        enabled: true,
        backups: [{ slot: 2, enabled: true, agent: 'claude' }]
      }).success
    ).toBe(false)
    expect(
      BotModelRelaySchema.safeParse({
        enabled: true,
        backups: [{ slot: 2, enabled: false, agent: 'claude' }]
      }).success
    ).toBe(true)
  })

  it('derives model 1 from the bot and only enabled, complete backups in slot order', () => {
    const bot = makeTestBot({
      agent: 'codex',
      launch: { model: 'gpt-6', options: { effort: 'high' } },
      modelRelay: {
        enabled: true,
        backups: [relay.backups[1]!, { ...relay.backups[0]!, enabled: false }]
      }
    })
    expect(botModelRelayChain(bot).map((slot) => slot.slot)).toEqual([1, 3])
    // A manually selected disabled backup with a configured model still resolves as effective setup.
    expect(botModelRelayEffectiveSetup(bot, 2)).toMatchObject({
      activeSlot: 2,
      setup: { slot: 2, agent: 'antigravity' }
    })
    expect(botModelRelayEffectiveSetup(bot, 3).setup.agent).toBe('claude')
    const unconfiguredBackupBot = makeTestBot({
      agent: 'codex',
      launch: { model: 'gpt-6' },
      modelRelay: {
        enabled: true,
        backups: [{ slot: 2, enabled: false, agent: 'antigravity' }]
      }
    })
    expect(botModelRelayEffectiveSetup(unconfiguredBackupBot, 2)).toMatchObject({
      activeSlot: 1,
      setup: { slot: 1, agent: 'codex' }
    })
  })

  it('matches a session record to the slot it currently runs', () => {
    const bot = makeTestBot({
      agent: 'codex',
      launch: { model: 'gpt-6' },
      modelRelay: relay
    })
    expect(
      botModelRelaySlotOfRun(
        bot,
        { provider: 'antigravity', options: { model: 'gemini-pro', effort: 'high' } },
        1
      )
    ).toBe(2)
    expect(botModelRelaySlotOfRun(bot, { provider: 'claude', options: { model: 'opus' } }, 1)).toBe(
      3
    )
    expect(botModelRelaySlotOfRun(bot, { provider: 'codex', options: { model: 'gpt-6' } }, 3)).toBe(
      1
    )
    expect(botModelRelaySlotOfRun(bot, { provider: 'unknown', options: {} }, 2)).toBe(2)

    // Prefers exact effort match over an effort-omitted primary slot on the same agent and model.
    const sameModelBot = makeTestBot({
      agent: 'codex',
      launch: { model: 'gpt-5.6-sol' },
      modelRelay: {
        enabled: true,
        backups: [
          {
            slot: 2,
            enabled: true,
            agent: 'codex',
            launch: { model: 'gpt-5.6-sol', options: { effort: 'high' } }
          }
        ]
      }
    })
    expect(
      botModelRelaySlotOfRun(
        sameModelBot,
        { provider: 'codex', options: { model: 'gpt-5.6-sol', effort: 'high' } },
        1
      )
    ).toBe(2)
    expect(
      botModelRelaySlotOfRun(
        sameModelBot,
        { provider: 'codex', options: { model: 'gpt-5.6-sol', effort: 'medium' } },
        2
      )
    ).toBe(1)
  })
})

describe('model relay slot choice and cooldowns', () => {
  it('skips cooled down slots and never wraps back to model 1', () => {
    const chain = [
      { slot: 1 as const, agent: 'codex' as const },
      { slot: 2 as const, agent: 'antigravity' as const },
      { slot: 3 as const, agent: 'claude' as const }
    ]
    expect(nextModelRelaySlot(chain, 1, {}, 100)?.slot).toBe(2)
    expect(nextModelRelaySlot(chain, 1, { 2: { until: 200 } }, 100)?.slot).toBe(3)
    expect(nextModelRelaySlot(chain, 1, { 2: { until: 200 }, 3: { until: 300 } }, 100)).toBeNull()
    expect(nextModelRelaySlot(chain, 3, {}, 100)).toBeNull()
  })

  it('uses provider reset times for usage limits and exponential backoff otherwise', () => {
    const now = 10_000
    expect(relayBackoffMs('usage_limit', 1, now + 5_000, now)).toBe(5_000)
    expect(relayBackoffMs('usage_limit', 1, now - 5_000, now)).toBe(
      MODEL_RELAY_DEFAULT_USAGE_LIMIT_COOLDOWN_MS
    )
    expect(relayBackoffMs('rate_limited', 1, undefined, now)).toBe(MODEL_RELAY_RATE_LIMIT_BASE_MS)
    expect(relayBackoffMs('rate_limited', 2, undefined, now)).toBe(
      MODEL_RELAY_RATE_LIMIT_BASE_MS * 2
    )
  })

  it('requires both task completion and primary recovery for switchback', () => {
    const now = 1000
    let state = emptyRelayState('bot-1', now)
    state = {
      ...state,
      activeSlot: 2,
      switchback: { targetSlot: 1, sourceSlot: 2, armedAt: now, sessions: ['s'] }
    }
    expect(relaySwitchbackReady(state, now)).toBe(false)
    state = { ...state, switchback: { ...state.switchback!, completedAt: 1200 } }
    state = withRelayCooldown(state, 1, { until: 2000, at: now, reason: 'usage_limit' })
    expect(relaySwitchbackReady(state, 1500)).toBe(false)
    expect(relaySwitchbackReady(state, 2000)).toBe(true)
    state = clearRelayCooldown(state, 1)
    state = { ...state, switchback: { ...state.switchback!, completedAt: undefined } }
    state = withRelayCooldown(state, 1, { until: 2000, at: now, reason: 'usage_limit' })
    expect(relaySwitchbackReady(state, 2500)).toBe(false)
  })

  it('waits for a reset days away, and for no task end once a failed turn was relayed', () => {
    const now = 1000
    const fourDays = 4 * 24 * 60 * 60_000
    expect(relayBackoffMs('usage_limit', 1, now + fourDays, now)).toBe(fourDays)
    const state = withRelayCooldown(
      {
        ...emptyRelayState('bot-1', now),
        activeSlot: 2,
        switchback: {
          targetSlot: 1,
          sourceSlot: 2,
          armedAt: now,
          sessions: ['s'],
          failedTurnId: 't1'
        }
      },
      1,
      { until: now + fourDays, at: now, reason: 'usage_limit' }
    )
    expect(relaySwitchbackReady(state, now + fourDays - 1)).toBe(false)
    expect(relaySwitchbackReady(state, now + fourDays)).toBe(true)
  })

  it('keeps bounded history and clears halt after expiry checks', () => {
    let state = emptyRelayState('bot-1', 100)
    for (let index = 0; index < 25; index += 1) {
      state = pushRelayHistory(state, {
        at: index,
        from: 1,
        to: 2,
        reason: 'rate_limited',
        actor: 'auto'
      })
    }
    expect(state.history).toHaveLength(20)
    expect(state.history[0]!.at).toBe(24)
    const halted = { ...state, halted: { at: 10, fromSlot: 1 as const, failures: [] } }
    expect(relayHaltedActive(halted, 100)).toBe(true)
  })
})
