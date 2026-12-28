import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { readAgentSessionExecutionOptions } from '../../agent-session/options/protocol/agent-session-execution-options'
import { OptionKey } from '../../rpc-contract/agent-launch/agent-launch-settings-params'
import { parseStructuredLaunchSeedOptions } from '../../native-chat/input/session-options/native-chat-session-option-defaults'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../agent-launch/permissions/agent-chat-permission-mode'
import { encodeStructuredAgentSessionOptionValue } from '../../agent-session/options/selection/structured-agent-session-option-codec'
import {
  findCatalogModel,
  getAgentSessionOptionLaunchCatalog
} from '../../agent-session/options/agent-session-option-catalog'
import { isAntigravityLeveledModel } from '../../agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import type { AgentType } from '../../agent-status/contracts/agent-status-types'
import {
  confirmsListedEffortAtSend,
  requiresLiveEffortOption
} from '../../agent-session/options/model-catalog/agent-model-catalog-ownership'

const ChoiceValue = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(512)
    .refine((value) => !value.includes('\0'))
)

/** The model and session options (effort, fast mode…) the owner picked for the bot's agent; each of its
 *  new chats starts on them. Absent, its chats start on the native chat defaults. Belongs to `agent`:
 *  changing the agent drops it. Permission stays in the bot's own `permissionMode`. */
export const BotLaunchSchema = lazyZodSchema(() =>
  z
    .object({
      model: ChoiceValue.optional(),
      options: z
        .record(OptionKey, ChoiceValue)
        .refine((value) => Object.keys(value).length <= 32)
        .optional()
    })
    .strict()
    // Values a chat's send would refuse never save, so a saved launch cannot refuse every chat it starts.
    .refine(
      (launch) =>
        readAgentSessionExecutionOptions({
          ...launch.options,
          ...(launch.model ? { model: launch.model } : {})
        }) !== null,
      'Invalid launch choice'
    )
)

export type BotLaunch = z.infer<typeof BotLaunchSchema>

/** The bot's launch as a new chat's seed options, or undefined when nothing seedable is picked.
 *  Values are the picker's encoded strings (fast mode is "true"), as a saved seed's are. */
export function botLaunchSeedOptions(
  launch: (Pick<BotLaunch, 'model'> & { options?: Readonly<Record<string, string>> }) | undefined
): Record<string, string> | undefined {
  const { [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: _permission, ...seed } =
    parseStructuredLaunchSeedOptions({
      ...launch?.options,
      ...(launch?.model ? { model: launch.model } : {})
    }) ?? {}
  return Object.keys(seed).length ? seed : undefined
}

/** What a bot keeps from the agent picker: only the seedable choices made, so everything else
 *  follows the native chat defaults. */
export function botLaunchFromChoices(choices: {
  model?: string
  options?: Readonly<Record<string, string>>
}): BotLaunch | undefined {
  const { model, ...options } = botLaunchSeedOptions(choices) ?? {}
  if (!model && !Object.keys(options).length) {
    return undefined
  }
  return { ...(model ? { model } : {}), ...(Object.keys(options).length ? { options } : {}) }
}

type BotLaunchPick = {
  modelId: string
  optionId: string
  value: string | boolean
  adoptModelAsLaunchDefault?: boolean
}

/** The `options` the static launch catalog offers `modelId`, by its row or `unknownModelOptions`. */
export function optionsModelOffers(
  agent: AgentType,
  modelId: string,
  options: Readonly<Record<string, string>>
): Record<string, string> {
  // A leveled Antigravity id carries its effort, so it keeps no option.
  if (isAntigravityLeveledModel(agent, modelId)) {
    return {}
  }
  const catalog = getAgentSessionOptionLaunchCatalog(agent)
  const offered = catalog
    ? (findCatalogModel(catalog, modelId)?.options ?? catalog.unknownModelOptions ?? [])
    : []
  // A send may refuse an effort the new model lacks, and a bot's chats run unattended.
  const dropsEffort = confirmsListedEffortAtSend(agent)
  return Object.fromEntries(
    Object.entries(options).filter(([id, value]) => {
      const kind = offered.find((option) => option.id === id)?.kind
      return (
        kind !== undefined &&
        !(id === 'effort' && dropsEffort) &&
        (kind.type === 'boolean' ||
          kind.choices.length === 0 ||
          kind.choices.some((choice) => choice.value === value))
      )
    })
  )
}

/** Whether `modelId` may run an option picked for another model. A model the static catalog has no
 *  options for may: its send skips an effort it lacks, except where the send would refuse it or
 *  only the model's live menu can name its levels.
 *  A row cannot refuse an option whose choices only the live catalog lists (Codex speed tiers). */
function modelMayRunOption(
  agent: AgentType,
  modelId: string | undefined,
  id: string,
  value: string
): boolean {
  const catalog = getAgentSessionOptionLaunchCatalog(agent)
  const row = catalog && modelId !== undefined ? findCatalogModel(catalog, modelId) : undefined
  if (!(row?.options ?? catalog?.unknownModelOptions)?.length) {
    return !(
      id === 'effort' &&
      (confirmsListedEffortAtSend(agent) || requiresLiveEffortOption(agent))
    )
  }
  const unlisted = catalog?.unknownModelOptions?.find((option) => option.id === id)?.kind
  if (
    row &&
    !row.options.some((option) => option.id === id) &&
    unlisted?.type === 'select' &&
    unlisted.choices.length === 0
  ) {
    return true
  }
  return id in optionsModelOffers(agent, modelId ?? '', { [id]: value })
}

/** A group seat's options after a save edited `keys` of its bot's launch. The bot's own values were
 *  checked for the bot's model, so a seat on that model takes them as they are. */
export function seatOptionsAfterLaunchEdit(
  agent: AgentType,
  seat: Readonly<Record<string, string>>,
  bot: Readonly<Record<string, string>>,
  keys: readonly string[]
): Record<string, string> {
  // A seat that takes the bot's model takes its whole launch, as Home Chats do.
  if (keys.includes('model')) {
    return { ...bot }
  }
  const next: Record<string, string> = { ...seat }
  for (const key of keys) {
    const value = bot[key]
    if (value === undefined) {
      delete next[key]
    } else if (seat.model === bot.model || modelMayRunOption(agent, seat.model, key, value)) {
      next[key] = value
    }
  }
  return next
}

/** A model or option picked in one of the bot's own conversations, kept on the bot as the owner's
 *  chat picks are kept for chats: a pick for another model keeps only the options that model offers,
 *  and a guessed CLI default (`adoptModelAsLaunchDefault: false`) never becomes the bot's model. */
export function botLaunchWithPicks(
  agent: AgentType,
  launch: BotLaunch | undefined,
  picks: readonly BotLaunchPick[]
): BotLaunch | undefined {
  let model = launch?.model
  let options: Record<string, string> = { ...launch?.options }
  const adopt = (modelId: string): void => {
    if (model !== undefined && model !== modelId) {
      options = optionsModelOffers(agent, modelId, options)
    }
    model = modelId
  }
  for (const pick of picks) {
    if (pick.optionId === 'model') {
      if (pick.adoptModelAsLaunchDefault !== false && typeof pick.value === 'string') {
        adopt(pick.value)
      }
      continue
    }
    if (pick.adoptModelAsLaunchDefault !== false) {
      adopt(pick.modelId)
    } else if (model !== pick.modelId) {
      // An option for a model the bot does not run is not the bot's to keep.
      continue
    }
    const encoded = encodeStructuredAgentSessionOptionValue(pick.optionId, pick.value)
    if (encoded !== null) {
      options[pick.optionId] = encoded
    }
  }
  const next = botLaunchFromChoices({ ...(model ? { model } : {}), options })
  return next && BotLaunchSchema.safeParse(next).success ? next : launch
}

export const BOT_AUTO_COMPACT_MIN_PERCENT = 1
export const BOT_AUTO_COMPACT_MAX_PERCENT = 100

/** The share of the context window at which a Claude Code bot's chats compact on their own. */
export const BotAutoCompactPercentSchema = lazyZodSchema(() =>
  z.number().int().min(BOT_AUTO_COMPACT_MIN_PERCENT).max(BOT_AUTO_COMPACT_MAX_PERCENT)
)

/** Claude Code reads it from settings `env`; the flag settings layer beats the user's own files. */
export const CLAUDE_AUTO_COMPACT_PERCENT_ENV = 'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE'

export function botAutoCompactSupported(agent: string): boolean {
  return agent === 'claude'
}

/** The threshold a bot's session launches with, or null to keep the agent's own. */
export function botSessionAutoCompactPercent(
  bot: { agent: string; autoCompactPercent?: number | null } | null | undefined
): number | null {
  return bot && botAutoCompactSupported(bot.agent) ? (bot.autoCompactPercent ?? null) : null
}

/** `--percent` text as a percent to save, or null when it is not a whole number in range. */
export function parseBotAutoCompactPercent(text: string): number | null {
  const trimmed = text.trim().replace(/%$/, '')
  if (!/^\d+$/.test(trimmed)) {
    return null
  }
  const parsed = BotAutoCompactPercentSchema.safeParse(Number(trimmed))
  return parsed.success ? parsed.data : null
}
