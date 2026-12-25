import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import type { Bot, BotAgent } from '../bot-types'
import { BOT_AGENTS } from './bot-agents'
import { BotLaunchSchema, type BotLaunch } from './chats/bot-launch'

export const MODEL_RELAY_SLOTS = [1, 2, 3] as const
export type RelaySlot = (typeof MODEL_RELAY_SLOTS)[number]
export type RelayBackupSlot = 2 | 3

/** How long a slot stays out after a failure when the provider names no reset time. */
export const MODEL_RELAY_DEFAULT_USAGE_LIMIT_COOLDOWN_MS = 15 * 60_000
export const MODEL_RELAY_RATE_LIMIT_BASE_MS = 60_000
export const MODEL_RELAY_RATE_LIMIT_MAX_MS = 30 * 60_000
export const MODEL_RELAY_AUTH_COOLDOWN_MS = 10 * 60_000
export const MODEL_RELAY_EXIT_BASE_MS = 30_000
export const MODEL_RELAY_EXIT_MAX_MS = 10 * 60_000
export const MODEL_RELAY_UNAVAILABLE_BASE_MS = 60_000
export const MODEL_RELAY_UNAVAILABLE_MAX_MS = 15 * 60_000
export const MODEL_RELAY_SWITCH_FAILED_COOLDOWN_MS = 60_000
export const MODEL_RELAY_MAX_SWITCHES_PER_TURN = 2
export const MODEL_RELAY_ROLLING_WINDOW_MS = 10 * 60_000
export const MODEL_RELAY_ROLLING_MAX_SWITCHES = 5
export const MODEL_RELAY_HISTORY_LIMIT = 20
export const MODEL_RELAY_ATTEMPTS_LIMIT = 64
/** Longest reset a provider names that is trusted: monthly plans reset within a month. */
export const MODEL_RELAY_MAX_RESET_WAIT_MS = 35 * 24 * 60 * 60 * 1000

/** Sent to the next engine in the same session; the carried handoff supplies prior context. */
export const MODEL_RELAY_CONTINUE_MESSAGE =
  'Continue the current task where it left off. Another model/engine has taken over this chat after a failure. Use the carried-over conversation context as background, do not repeat work already completed, keep any pending questions or decisions intact, and finish the original request.'

export const BotModelRelaySlotSchema = lazyZodSchema(() =>
  z
    .object({
      slot: z.union([z.literal(2), z.literal(3)]),
      enabled: z.boolean(),
      agent: z.enum(BOT_AGENTS),
      launch: BotLaunchSchema.optional()
    })
    .strict()
)

export type BotModelRelayBackup = z.infer<typeof BotModelRelaySlotSchema>

export const BotModelRelaySchema = lazyZodSchema(() =>
  z
    .object({
      enabled: z.boolean(),
      backups: z.array(BotModelRelaySlotSchema).max(2)
    })
    .strict()
    .refine(
      (value) => new Set(value.backups.map((backup) => backup.slot)).size === value.backups.length,
      { path: ['backups'] }
    )
    .refine(
      (value) => value.backups.every((backup) => !backup.enabled || Boolean(backup.launch?.model)),
      { path: ['backups'] }
    )
)

export type BotModelRelay = z.infer<typeof BotModelRelaySchema>

export type RelayFailureReason =
  | 'usage_limit'
  | 'rate_limited'
  | 'auth'
  | 'provider_exit'
  | 'provider_unavailable'
  | 'switch_failed'

export type RelaySlotSetup = {
  slot: RelaySlot
  agent: BotAgent
  launch?: BotLaunch
}

export function botModelRelayPrimarySetup(bot: Pick<Bot, 'agent' | 'launch'>): RelaySlotSetup {
  return { slot: 1, agent: bot.agent, ...(bot.launch ? { launch: bot.launch } : {}) }
}

export function botModelRelayBackup(
  relay: BotModelRelay | null | undefined,
  slot: RelayBackupSlot
): BotModelRelayBackup | undefined {
  return relay?.backups.find((backup) => backup.slot === slot)
}

export function botModelRelayBackupSetups(
  relay: BotModelRelay | null | undefined,
  includeDisabled = false
): RelaySlotSetup[] {
  if (!relay) {
    return []
  }
  return [...relay.backups]
    .sort((left, right) => left.slot - right.slot)
    .filter((backup) => includeDisabled || (backup.enabled && Boolean(backup.launch?.model)))
    .map((backup) => ({
      slot: backup.slot,
      agent: backup.agent,
      ...(backup.launch ? { launch: backup.launch } : {})
    }))
}

/** Enabled chain in slot order; model 1 is always the bot's own agent and launch. */
export function botModelRelayChain(
  bot: Pick<Bot, 'agent' | 'launch' | 'modelRelay'>
): RelaySlotSetup[] {
  return [botModelRelayPrimarySetup(bot), ...botModelRelayBackupSetups(bot.modelRelay)]
}

export function botModelRelaySlotSetup(
  bot: Pick<Bot, 'agent' | 'launch' | 'modelRelay'>,
  slot: RelaySlot
): RelaySlotSetup | undefined {
  return botModelRelayChain(bot).find((entry) => entry.slot === slot)
}

export function botModelRelaySlotEnabled(
  bot: Pick<Bot, 'agent' | 'launch' | 'modelRelay'>,
  slot: RelaySlot
): boolean {
  return botModelRelaySlotSetup(bot, slot) !== undefined
}

/** The setup the bot runs on now; falls back to its primary when the active slot is gone. */
export function botModelRelayEffectiveSetup(
  bot: Pick<Bot, 'agent' | 'launch' | 'modelRelay'>,
  activeSlot: RelaySlot
): { setup: RelaySlotSetup; activeSlot: RelaySlot } {
  const setup = botModelRelaySlotSetup(bot, activeSlot) ?? botModelRelayPrimarySetup(bot)
  return { setup, activeSlot: setup.slot }
}

export function botModelRelaySameSlot(
  left: Pick<RelaySlotSetup, 'agent' | 'launch'> | undefined,
  right: Pick<RelaySlotSetup, 'agent' | 'launch'> | undefined
): boolean {
  if (!left || !right) {
    return false
  }
  return JSON.stringify(relaySetupKey(left)) === JSON.stringify(relaySetupKey(right))
}

function relaySetupKey(setup: Pick<RelaySlotSetup, 'agent' | 'launch'>): unknown[] {
  const options = Object.entries(setup.launch?.options ?? {}).sort(([a], [b]) => a.localeCompare(b))
  return [setup.agent, setup.launch?.model ?? null, options]
}

/** The slot a session record currently runs, matched by provider and launch options. */
export function botModelRelaySlotOfRun(
  bot: Pick<Bot, 'agent' | 'launch' | 'modelRelay'>,
  record: { provider: string; options?: Readonly<Record<string, string>> } | null | undefined,
  fallbackSlot: RelaySlot
): RelaySlot {
  if (!record) {
    return fallbackSlot
  }
  const chain = botModelRelayChain(bot)
  const options = record.options ?? {}
  const model = options.model
  const matched = chain.find(
    (slot) =>
      slot.agent === record.provider &&
      (slot.launch?.model ?? undefined) === model &&
      Object.entries(slot.launch?.options ?? {}).every(([key, value]) => options[key] === value)
  )
  if (matched) {
    return matched.slot
  }
  const sameAgent = chain.filter((slot) => slot.agent === record.provider)
  if (sameAgent.length === 1) {
    return sameAgent[0]!.slot
  }
  return fallbackSlot
}

export function botModelRelayEffortChoices(
  catalog:
    | {
        models: readonly {
          id: string
          options: readonly {
            id: string
            kind:
              | {
                  type: 'select'
                  choices: readonly { value: string; label: string; shortLabel?: string }[]
                }
              | { type: 'boolean'; defaultValue: boolean }
          }[]
        }[]
        unknownModelOptions?: readonly {
          id: string
          kind:
            | {
                type: 'select'
                choices: readonly { value: string; label: string; shortLabel?: string }[]
              }
            | { type: 'boolean'; defaultValue: boolean }
        }[]
      }
    | null
    | undefined,
  modelId: string | undefined
): { value: string; label: string; shortLabel?: string }[] | null {
  if (!catalog) {
    return null
  }
  const option =
    (modelId ? catalog.models.find((model) => model.id === modelId)?.options : undefined) ??
    catalog.unknownModelOptions ??
    []
  const effort = option.find((entry) => entry.id === 'effort')
  return effort?.kind.type === 'select'
    ? effort.kind.choices.map((choice) => ({
        value: choice.value,
        label: choice.label,
        ...(choice.shortLabel ? { shortLabel: choice.shortLabel } : {})
      }))
    : []
}

export function nextModelRelaySlot(
  chain: readonly RelaySlotSetup[],
  fromSlot: RelaySlot,
  cooldowns: Partial<Record<RelaySlot, { until: number }>>,
  now: number
): RelaySlotSetup | null {
  for (const setup of chain) {
    if (setup.slot <= fromSlot) {
      continue
    }
    const cooldown = cooldowns[setup.slot]
    if (cooldown && cooldown.until > now) {
      continue
    }
    return setup
  }
  return null
}

export function relayBackoffMs(
  reason: RelayFailureReason,
  failures: number,
  resetsAt?: number,
  now = Date.now()
): number {
  const attempt = Math.max(1, failures)
  switch (reason) {
    case 'usage_limit':
      if (
        resetsAt !== undefined &&
        Number.isFinite(resetsAt) &&
        resetsAt > now &&
        resetsAt - now <= MODEL_RELAY_MAX_RESET_WAIT_MS
      ) {
        return resetsAt - now
      }
      return MODEL_RELAY_DEFAULT_USAGE_LIMIT_COOLDOWN_MS
    case 'rate_limited':
      return Math.min(
        MODEL_RELAY_RATE_LIMIT_MAX_MS,
        MODEL_RELAY_RATE_LIMIT_BASE_MS * 2 ** (attempt - 1)
      )
    case 'auth':
      return MODEL_RELAY_AUTH_COOLDOWN_MS
    case 'provider_exit':
      return Math.min(MODEL_RELAY_EXIT_MAX_MS, MODEL_RELAY_EXIT_BASE_MS * 2 ** (attempt - 1))
    case 'provider_unavailable':
      return Math.min(
        MODEL_RELAY_UNAVAILABLE_MAX_MS,
        MODEL_RELAY_UNAVAILABLE_BASE_MS * 2 ** (attempt - 1)
      )
    case 'switch_failed':
      return MODEL_RELAY_SWITCH_FAILED_COOLDOWN_MS
  }
}

export function primaryAgentLabel(agent: BotAgent): string {
  return BOT_AGENTS.includes(agent) ? agent : agent
}
