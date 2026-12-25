import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { BOT_AGENTS } from './bot-agents'
import { BotLaunchSchema } from './chats/bot-launch'
import {
  MODEL_RELAY_ATTEMPTS_LIMIT,
  MODEL_RELAY_HISTORY_LIMIT,
  type RelayFailureReason,
  type RelaySlot
} from './bot-model-relay'

export const RELAY_FAILURE_REASONS = [
  'usage_limit',
  'rate_limited',
  'auth',
  'provider_exit',
  'provider_unavailable',
  'switch_failed'
] as const satisfies readonly RelayFailureReason[]

export const RELAY_SWITCH_CHANGE_REASONS = [
  ...RELAY_FAILURE_REASONS,
  'switchback',
  'manual',
  'chain_edit',
  'resume',
  'recovered'
] as const

export type RelaySwitchChangeReason = (typeof RELAY_SWITCH_CHANGE_REASONS)[number]

export const RelaySlotSchema = lazyZodSchema(() =>
  z.union([z.literal(1), z.literal(2), z.literal(3)])
)

export const RelayFailureReasonSchema = lazyZodSchema(() => z.enum(RELAY_FAILURE_REASONS))

export const RelayCooldownSchema = lazyZodSchema(() =>
  z.object({
    until: z.number(),
    at: z.number(),
    reason: RelayFailureReasonSchema,
    detail: z.string().max(200).optional(),
    failureTurnId: z.string().optional(),
    failures: z.number().int().positive().optional()
  })
)

export type RelayCooldown = z.infer<typeof RelayCooldownSchema>

export const RelaySwitchRecordSchema = lazyZodSchema(() =>
  z.object({
    at: z.number(),
    from: RelaySlotSchema,
    to: RelaySlotSchema.nullable(),
    reason: z.enum(RELAY_SWITCH_CHANGE_REASONS),
    actor: z.enum(['auto', 'user']),
    sessionId: z.string().optional(),
    turnId: z.string().optional(),
    detail: z.string().max(200).optional()
  })
)

export type RelaySwitchRecord = z.infer<typeof RelaySwitchRecordSchema>

export const RelayFailureEntrySchema = lazyZodSchema(() =>
  z.object({
    slot: RelaySlotSchema,
    reason: RelayFailureReasonSchema,
    detail: z.string().max(200).optional()
  })
)

export type RelayFailureEntry = z.infer<typeof RelayFailureEntrySchema>

export const ModelRelaySwitchbackSchema = lazyZodSchema(() =>
  z.object({
    targetSlot: z.literal(1),
    sourceSlot: z.union([z.literal(2), z.literal(3)]),
    armedAt: z.number(),
    sessions: z.array(z.string().min(1)).max(16),
    completedAt: z.number().optional(),
    failedTurnId: z.string().optional()
  })
)

export const ModelRelayHaltedSchema = lazyZodSchema(() =>
  z.object({
    at: z.number(),
    fromSlot: RelaySlotSchema,
    failures: z.array(RelayFailureEntrySchema),
    sessionId: z.string().optional(),
    turnId: z.string().optional(),
    reason: RelayFailureReasonSchema.optional(),
    until: z.number().optional()
  })
)

export const RelayAttemptSchema = lazyZodSchema(() =>
  z.object({ count: z.number().int().nonnegative(), at: z.number() })
)

export const ModelRelayOverrideSchema = lazyZodSchema(() =>
  z.object({
    agent: z.enum(BOT_AGENTS),
    launch: BotLaunchSchema.optional(),
    sessionId: z.string().min(1),
    at: z.number()
  })
)

export type ModelRelayOverride = z.infer<typeof ModelRelayOverrideSchema>

export const BotModelRelayRuntimeStateSchema = lazyZodSchema(() =>
  z.object({
    botId: z.string().min(1),
    activeSlot: RelaySlotSchema,
    since: z.number(),
    revision: z.number().int().nonnegative(),
    cooldowns: z.record(z.string(), RelayCooldownSchema).optional(),
    halted: ModelRelayHaltedSchema.optional(),
    switchback: ModelRelaySwitchbackSchema.optional(),
    attempts: z.record(z.string(), RelayAttemptSchema).optional(),
    history: z.array(RelaySwitchRecordSchema).default([]),
    manual: z.object({ slot: RelaySlotSchema, at: z.number() }).optional(),
    override: ModelRelayOverrideSchema.optional()
  })
)

export type BotModelRelayRuntimeState = z.infer<typeof BotModelRelayRuntimeStateSchema>
export type RelaySlotCooldownMap = Partial<Record<RelaySlot, RelayCooldown>>

export const BotModelRelayStoreFileSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1).default(1),
    bots: z.record(z.string(), BotModelRelayRuntimeStateSchema).default({})
  })
)

export type BotModelRelayStoreFile = z.infer<typeof BotModelRelayStoreFileSchema>

export function emptyRelayState(botId: string, now = Date.now()): BotModelRelayRuntimeState {
  return {
    botId,
    activeSlot: 1,
    since: now,
    revision: 0,
    cooldowns: {},
    attempts: {},
    history: []
  }
}

export function relayCooldownsOf(state: BotModelRelayRuntimeState): RelaySlotCooldownMap {
  const result: RelaySlotCooldownMap = {}
  for (const slot of [1, 2, 3] as const) {
    const cooldown = state.cooldowns?.[String(slot)]
    if (cooldown) {
      result[slot] = cooldown
    }
  }
  return result
}

export function clearRelayCooldown(
  state: BotModelRelayRuntimeState,
  slot: RelaySlot
): BotModelRelayRuntimeState {
  if (!state.cooldowns?.[String(slot)]) {
    return state
  }
  const next = { ...state.cooldowns }
  delete next[String(slot)]
  return { ...state, cooldowns: next }
}

export function withRelayCooldown(
  state: BotModelRelayRuntimeState,
  slot: RelaySlot,
  cooldown: RelayCooldown
): BotModelRelayRuntimeState {
  return { ...state, cooldowns: { ...state.cooldowns, [String(slot)]: cooldown } }
}

export function pushRelayHistory(
  state: BotModelRelayRuntimeState,
  record: RelaySwitchRecord
): BotModelRelayRuntimeState {
  return {
    ...state,
    history: [record, ...state.history].slice(0, MODEL_RELAY_HISTORY_LIMIT)
  }
}

export function pruneRelayAttempts(
  state: BotModelRelayRuntimeState,
  now: number
): BotModelRelayRuntimeState {
  const attempts = state.attempts ?? {}
  const kept = Object.entries(attempts)
    .filter(([, attempt]) => now - attempt.at <= 24 * 60 * 60 * 1000)
    .slice(-MODEL_RELAY_ATTEMPTS_LIMIT)
  return { ...state, attempts: Object.fromEntries(kept) }
}

export function bumpRelayAttempt(
  state: BotModelRelayRuntimeState,
  key: string,
  now: number
): { state: BotModelRelayRuntimeState; count: number } {
  const count = (state.attempts?.[key]?.count ?? 0) + 1
  return {
    count,
    state: pruneRelayAttempts(
      { ...state, attempts: { ...state.attempts, [key]: { count, at: now } } },
      now
    )
  }
}

export function relayCooldownActive(
  state: BotModelRelayRuntimeState,
  slot: RelaySlot,
  now: number
): boolean {
  const cooldown = state.cooldowns?.[String(slot)]
  return cooldown !== undefined && cooldown.until > now
}

export function relayHaltedActive(state: BotModelRelayRuntimeState, now: number): boolean {
  return (
    state.halted !== undefined && (state.halted.until === undefined || state.halted.until > now)
  )
}

export function primaryRelayRecovered(state: BotModelRelayRuntimeState, now: number): boolean {
  const cooldown = state.cooldowns?.['1']
  return cooldown === undefined || cooldown.until <= now
}

/** Model 1 is available again and the task was relayed, or a turn ended since a manual switch. The
 *  caller still checks that none of the bot's chats is working. */
export function relaySwitchbackReady(state: BotModelRelayRuntimeState, now: number): boolean {
  const switchback = state.switchback
  return (
    switchback !== undefined &&
    state.activeSlot === switchback.sourceSlot &&
    (switchback.failedTurnId !== undefined || switchback.completedAt !== undefined) &&
    primaryRelayRecovered(state, now)
  )
}

export function relayRecentSwitchCount(
  state: BotModelRelayRuntimeState,
  now: number,
  windowMs: number
): number {
  return state.history.filter(
    (entry) =>
      entry.actor === 'auto' &&
      entry.reason !== 'switchback' &&
      entry.reason !== 'recovered' &&
      now - entry.at <= windowMs &&
      entry.to !== null
  ).length
}
