import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { readAgentSessionExecutionOptions } from '../agent-session/options/protocol/agent-session-execution-options'
import { OptionKey } from '../rpc-contract/agent-launch/agent-launch-settings-params'
import { parseStructuredLaunchSeedOptions } from '../native-chat/input/session-options/native-chat-session-option-defaults'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../agent-launch/permissions/agent-chat-permission-mode'
import { encodeStructuredAgentSessionOptionValue } from '../agent-session/options/selection/structured-agent-session-option-codec'
import {
  findCatalogModel,
  findCatalogOption,
  getAgentSessionOptionLaunchCatalog
} from '../agent-session/options/agent-session-option-catalog'
import { piModelOptionIdRefusal } from '../agent-session/options/catalog-providers/agent-session-option-catalog-pi'
import type { BotAgent } from './bot-record-schemas'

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

/** A model or option picked in one of the bot's own conversations, kept on the bot as the owner's
 *  chat picks are kept for chats: a pick for another model starts that model's options afresh, and
 *  a guessed CLI default (`adoptModelAsLaunchDefault: false`) never becomes the bot's model. */
export function botLaunchWithPicks(
  launch: BotLaunch | undefined,
  picks: readonly BotLaunchPick[]
): BotLaunch | undefined {
  let model = launch?.model
  let options: Record<string, string> = { ...launch?.options }
  const adopt = (modelId: string): void => {
    if (model !== undefined && model !== modelId) {
      options = {}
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

/** Validates a bot offer's launch choice (model and optional effort) against the schema and, when
 *  known, the target agent's launch catalog. Returns a clear refusal message, or undefined if valid. */
export function botOfferLaunchRefusal(launch: BotLaunch, agent?: BotAgent): string | undefined {
  if (!BotLaunchSchema.safeParse(launch).success) {
    return 'Invalid launch choice.'
  }
  const extraOptions = Object.keys(launch.options ?? {}).filter((key) => key !== 'effort')
  if (extraOptions.length > 0) {
    return `Bot offer launch only supports model and effort; unsupported option(s): ${extraOptions.join(', ')}.`
  }
  const rawModel = launch.model
  const rawEffort = launch.options?.effort
  const model = rawModel?.trim()
  const effort = rawEffort?.trim()
  if (rawModel !== undefined && !model) {
    return 'Missing value for --model.'
  }
  if (rawEffort !== undefined && !effort) {
    return 'Missing value for --effort.'
  }
  if (rawEffort !== undefined && rawEffort !== effort) {
    return '--effort must not have leading or trailing whitespace.'
  }
  if (effort && !model) {
    return '--effort requires --model.'
  }
  if (!model) {
    return 'Missing value for --model.'
  }
  if (rawModel !== model) {
    return '--model must not have leading or trailing whitespace.'
  }
  if (!agent) {
    return undefined
  }
  const piRefusal = agent === 'pi' ? piModelOptionIdRefusal(model) : undefined
  if (piRefusal) {
    return piRefusal
  }
  if (effort) {
    const catalog = getAgentSessionOptionLaunchCatalog(agent)
    if (catalog) {
      const catalogModel = findCatalogModel(catalog, model)
      const option =
        findCatalogOption(catalogModel, 'effort') ??
        (!catalogModel
          ? catalog.unknownModelOptions?.find((candidate) => candidate.id === 'effort')
          : undefined)
      if (
        option?.kind.type !== 'select' ||
        !option.kind.choices.some((choice) => choice.value === effort)
      ) {
        const supported =
          option?.kind.type === 'select' && option.kind.choices.length > 0
            ? ` (supported: ${option.kind.choices.map((choice) => choice.value).join(', ')})`
            : ''
        return `Agent ${agent} model ${model} does not support effort ${effort}${supported}.`
      }
    }
  }
  return undefined
}
