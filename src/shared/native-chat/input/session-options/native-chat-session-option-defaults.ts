import { codexChatSpeed, rememberedCodexSpeed } from './codex-chat-speed'
import { resolveAgentChoiceLayers } from '../../../agent-launch/choices/agent-choice-layers'
import { isTuiAgent } from '../../../agent-launch/catalog/tui-agent-config'
import type { AgentType } from '../../../agent-status/contracts/agent-status-types'
import {
  newChatPermissionModeForSettings,
  type NewChatPermissionSettings
} from '../../../agent-launch/permissions/agent-chat-permission-mode'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../agent-launch/permissions/agent-chat-permission-mode-option-id'
import type { GlobalSettings } from '../../../settings/global-settings-types'
import {
  findCatalogModel,
  getAgentSessionOptionCatalog,
  sessionOptionValueIsValid
} from '../../../agent-session/options/agent-session-option-catalog'
import type {
  NativeChatSessionOptionSettingsMutation,
  PersistedNativeChatSessionOptions,
  SessionOptionValue
} from '../native-chat-session-options'
import { isAntigravityLeveledModel } from '../../../agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import { confirmsListedEffortAtSend } from '../../../agent-session/options/model-catalog/agent-model-catalog-ownership'
import {
  STRUCTURED_LAUNCH_OPTION_IDS,
  STRUCTURED_LAUNCH_SEED_OPTION_IDS,
  narrowStructuredLaunchSeedOptions,
  parseStructuredLaunchSeedOptions
} from './structured-launch-seed-options'

export {
  STRUCTURED_LAUNCH_OPTION_IDS,
  STRUCTURED_LAUNCH_SEED_OPTION_IDS,
  narrowStructuredLaunchSeedOptions,
  parseStructuredLaunchSeedOptions
}

export function resolveNativeChatSessionOptionDefaults(
  persisted: PersistedNativeChatSessionOptions | null | undefined,
  agent: AgentType,
  modelOverride?: string
): Record<string, SessionOptionValue> | undefined {
  const entry = persisted?.[agent]
  // Preserve CLI-configured defaults until the user explicitly selects a model that authorizes launch flags.
  const candidate = modelOverride ?? entry?.model
  const modelId = typeof candidate === 'string' && candidate.trim() ? candidate : undefined
  if (!modelId) {
    return undefined
  }
  const values: Record<string, SessionOptionValue> = { model: modelId }
  const storedValues = entry?.valuesByModel?.[modelId]
  if (storedValues && typeof storedValues === 'object') {
    for (const [id, value] of Object.entries(storedValues)) {
      // A send may refuse a saved level for this agent, so each chat picks its own.
      if (
        sessionOptionValueIsValid(value) &&
        !(id === 'effort' && confirmsListedEffortAtSend(agent))
      ) {
        values[id] = value
      }
    }
  }
  return values
}

/** The saved selection a structured create seeds into its string-valued reservation. */
export function resolveStructuredLaunchSeedOptions(
  persisted: PersistedNativeChatSessionOptions | null | undefined,
  agent: AgentType
): Record<string, string> | undefined {
  return narrowStructuredLaunchSeedOptions(resolveNativeChatSessionOptionDefaults(persisted, agent))
}

/** Codex speed is shared across interactive models. Effort still belongs to the remembered model. */
export function structuredLaunchSeedOptions(
  settings:
    | (Pick<
        GlobalSettings,
        | 'nativeChatSessionOptions'
        | 'nativeChatPermissionMode'
        | 'agentLaunchChoices'
        | 'agentDefaultArgs'
      > &
        NewChatPermissionSettings)
    | null
    | undefined,
  agent: AgentType,
  source: 'chat' | 'configured' = 'configured'
): Record<string, string> | undefined {
  const interactive =
    source === 'chat' && agent === 'codex'
      ? settings?.nativeChatSessionOptions?.codex?.interactive
      : undefined
  const remembered =
    interactive && !settings?.agentLaunchChoices?.codex?.model
      ? resolveStructuredLaunchSeedOptions({ codex: interactive }, agent)
      : undefined
  const choices = isTuiAgent(agent)
    ? resolveAgentChoiceLayers({
        agent,
        argumentOwner: 'defaults',
        remembered: remembered?.model
          ? {
              model: remembered.model,
              options: remembered.effort ? { effort: remembered.effort } : {}
            }
          : undefined,
        defaults: settings?.agentLaunchChoices?.[agent]
      })
    : undefined
  const selection = choices
    ? parseStructuredLaunchSeedOptions({
        ...(!choices.options?.serviceTier && !choices.options?.fastMode
          ? rememberedCodexSpeed(interactive, settings?.agentDefaultArgs?.codex)
          : undefined),
        ...choices.options,
        model: choices.model
      })
    : undefined
  const permissionMode = newChatPermissionModeForSettings(agent, settings)
  return permissionMode
    ? { ...selection, [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: permissionMode }
    : selection
}

/** What a new chat seeds when picked onto `requested.model`: any Settings > Agents defaults that
 *  apply to it, with explicit overrides on top. */
export function structuredLaunchModelSeedOptions(
  settings: Parameters<typeof structuredLaunchSeedOptions>[0],
  agent: AgentType,
  requested: Readonly<Record<string, string>> & { model: string }
): Record<string, string> {
  if (isAntigravityLeveledModel(agent, requested.model)) {
    return { ...requested }
  }
  const agentDefaults = isTuiAgent(agent) ? settings?.agentLaunchChoices?.[agent] : undefined
  const defaults =
    agentDefaults && (agentDefaults.model === undefined || agentDefaults.model === requested.model)
      ? { ...agentDefaults, model: requested.model }
      : undefined
  const choices = isTuiAgent(agent)
    ? resolveAgentChoiceLayers({
        agent,
        argumentOwner: 'defaults',
        defaults,
        explicit: {
          model: requested.model,
          options: Object.fromEntries(Object.entries(requested).filter(([key]) => key !== 'model'))
        }
      })
    : undefined
  const selection = choices
    ? parseStructuredLaunchSeedOptions({ ...choices.options, model: choices.model })
    : { ...requested }
  return selection ?? { ...requested }
}

/** The owner's explicit new-chat choice for `agent` (Settings > Agents), without the permission default. */
export function explicitStructuredLaunchSeedOptions(
  settings: Parameters<typeof structuredLaunchSeedOptions>[0],
  agent: AgentType
): Record<string, string> | undefined {
  const { [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: _permission, ...seed } =
    structuredLaunchSeedOptions(settings, agent) ?? {}
  return Object.keys(seed).length > 0 ? seed : undefined
}

/** Apply settled picks in one pass for surfaces replacing the whole record, so later picks cannot drop earlier ones. */
export function applyNativeChatSessionOptionPicks(args: {
  persisted: PersistedNativeChatSessionOptions | null | undefined
  agent: AgentType
  picks: Extract<NativeChatSessionOptionSettingsMutation, { type: 'apply-picks' }>['picks']
}): PersistedNativeChatSessionOptions {
  let persisted = args.persisted ?? {}
  for (const pick of args.picks) {
    persisted = updateNativeChatSessionOptionDefaults({ persisted, agent: args.agent, ...pick })
  }
  return persisted
}

/** Applies user picks; null means the saved selection stays unchanged. */
export function applyNativeChatSessionOptionSettingsMutation(
  persisted: PersistedNativeChatSessionOptions | null | undefined,
  mutation: NativeChatSessionOptionSettingsMutation
): PersistedNativeChatSessionOptions | null {
  if (mutation.type === 'apply-picks') {
    if (mutation.agent !== 'codex') {
      return applyNativeChatSessionOptionPicks({
        persisted,
        agent: mutation.agent,
        picks: mutation.picks
      })
    }
    const picks = mutation.picks.filter(
      ({ optionId }) => optionId === 'model' || optionId === 'effort'
    )
    const speed = mutation.picks.findLast(
      ({ optionId }) => optionId === 'serviceTier' || optionId === 'fastMode'
    )
    if (!picks.length && !speed) {
      return null
    }
    const codex = persisted?.codex
    const next = applyNativeChatSessionOptionPicks({
      persisted: { codex: codex?.interactive },
      agent: 'codex',
      picks
    })
    const interactive = speed
      ? {
          ...next.codex,
          serviceTier: typeof speed.value === 'string' ? speed.value : undefined,
          fastMode: typeof speed.value === 'boolean' ? speed.value : undefined
        }
      : next.codex
    return { ...persisted, codex: { ...codex, interactive } }
  }
  // Older clients still send catalog-based clearing; observations cannot change a saved pick.
  return null
}

export function updateNativeChatSessionOptionDefaults(args: {
  persisted: PersistedNativeChatSessionOptions | null | undefined
  agent: AgentType
  modelId: string
  optionId: string
  value: SessionOptionValue
  /** Adopt by default or no launch can use the option. Picker withholds unconfirmed CLI-default guesses:
   * adopting one would emit -m on later launches and can fail on accounts lacking that model. */
  adoptModelAsLaunchDefault?: boolean
}): PersistedNativeChatSessionOptions {
  const currentAgent = args.persisted?.[args.agent]
  const currentModelValues = currentAgent?.valuesByModel?.[args.modelId] ?? {}
  const valuesByModel = {
    ...currentAgent?.valuesByModel,
    ...(args.optionId === 'model'
      ? {}
      : {
          [args.modelId]: { ...currentModelValues, [args.optionId]: args.value }
        })
  }
  return {
    ...args.persisted,
    [args.agent]: {
      ...currentAgent,
      ...(args.adoptModelAsLaunchDefault === false
        ? {}
        : { model: args.optionId === 'model' ? String(args.value) : args.modelId }),
      valuesByModel
    }
  }
}

/** A different model drops the prior model’s options, keeping the chat’s permission choice. Without
 *  a requested `model` the result only overlays the shown selection. */
export function structuredLaunchRequestedOptions(selection: {
  agent?: string
  explicit?: Readonly<Record<string, string>>
  held: Readonly<Record<string, string>>
  seed?: Readonly<Record<string, string>>
}): Readonly<Record<string, string>> | undefined {
  const { agent, held, seed, explicit } = selection
  const changed = held.model !== undefined && held.model !== explicit?.model
  const request: Record<string, string> = changed ? {} : { ...explicit }
  if (agent === 'codex') {
    if (held.fastMode !== undefined || held.serviceTier !== undefined) {
      delete request.fastMode
      delete request.serviceTier
    } else if (changed) {
      // A named launch model carries its own speed. Its seed may price a different model.
      const carry = codexChatSpeed(explicit) ?? (explicit?.model ? undefined : codexChatSpeed(seed))
      Object.assign(request, carry)
    }
  }
  if (!explicit) {
    return request.serviceTier || request.fastMode ? { ...request, ...held } : undefined
  }
  const permissionMode =
    explicit[AGENT_CHAT_PERMISSION_MODE_OPTION_ID] ?? seed?.[AGENT_CHAT_PERMISSION_MODE_OPTION_ID]
  return {
    ...(permissionMode ? { [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: permissionMode } : {}),
    ...(explicit.interactionMode ? { interactionMode: explicit.interactionMode } : {}),
    ...request,
    ...held
  }
}

/** A create without model replacement overlays the remembered effort onto a named Claude/Codex
 *  model; the catalog default approximates omission there. */
export function structuredLaunchCompatibleOptions(
  agent: AgentType,
  requested: Readonly<Record<string, string>>
): Readonly<Record<string, string>> {
  if (
    (agent !== 'claude' && agent !== 'codex') ||
    !requested.model ||
    requested.effort !== undefined
  ) {
    return requested
  }
  const catalog = getAgentSessionOptionCatalog(agent)
  const options =
    catalog && (findCatalogModel(catalog, requested.model)?.options ?? catalog.unknownModelOptions)
  const effort = options?.find((option) => option.id === 'effort')
  return effort?.kind.type === 'select' && effort.kind.defaultValue
    ? { ...requested, effort: effort.kind.defaultValue }
    : requested
}

export function seededPermissionMode(
  options: Readonly<Record<string, string>> | undefined
): Record<string, string> {
  const mode = options?.[AGENT_CHAT_PERMISSION_MODE_OPTION_ID]
  return mode ? { [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: mode } : {}
}
