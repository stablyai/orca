import { codexChatSpeed, rememberedCodexSpeed, type CodexSwitchSpeed } from './codex-chat-speed'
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
import {
  codexSpeedPick,
  remembersInteractiveChatPicks,
  type NativeChatSessionOptionSettingsMutation,
  type PersistedNativeChatSessionOptions,
  type SessionOptionValue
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

type ClaudeSelection = Partial<
  Pick<GlobalSettings, 'activeClaudeManagedAccountId' | 'activeClaudeManagedAccountIdsByRuntime'>
>

export function selectedClaudeAccount(settings: ClaudeSelection | null | undefined): string | null {
  return (
    settings?.activeClaudeManagedAccountIdsByRuntime?.host ??
    settings?.activeClaudeManagedAccountId ??
    null
  )
}

function accountKey(id: string | null): string {
  return id === null ? 'system' : `managed:${id}`
}

export function interactiveChatPicks(
  settings: (ClaudeSelection & Pick<GlobalSettings, 'nativeChatSessionOptions'>) | null | undefined,
  agent: AgentType
) {
  const saved = settings?.nativeChatSessionOptions?.[agent]
  return agent === 'claude'
    ? saved?.interactiveByAccount?.[accountKey(selectedClaudeAccount(settings))]
    : saved?.interactive
}

/** A Settings model overrides the remembered model and effort. Codex speed is independent. */
export function structuredLaunchSeedOptions(
  settings:
    | (Pick<
        GlobalSettings,
        | 'nativeChatSessionOptions'
        | 'nativeChatPermissionMode'
        | 'agentLaunchChoices'
        | 'agentDefaultArgs'
      > &
        NewChatPermissionSettings &
        ClaudeSelection)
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
    source === 'chat' &&
    remembersInteractiveChatPicks(agent) &&
    !settings?.agentLaunchChoices?.[agent]?.model
      ? resolveStructuredLaunchSeedOptions(
          { [agent]: interactiveChatPicks(settings, agent) },
          agent
        )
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

/** Picks for a model chosen with its agent (a switch or a launch), which no in-chat option write reports. */
export function chosenModelOptionPicks(
  options: Readonly<Record<string, string>> | undefined,
  speed?: CodexSwitchSpeed
): Extract<NativeChatSessionOptionSettingsMutation, { type: 'apply-picks' }>['picks'] {
  const { model, effort, serviceTier } = options ?? {}
  const picks = model
    ? [
        { modelId: model, optionId: 'model', value: model },
        ...(effort ? [{ modelId: model, optionId: 'effort', value: effort }] : [])
      ]
    : []
  if (speed && serviceTier) {
    const pick = {
      modelId: speed.modelId,
      optionId: 'serviceTier',
      value: serviceTier,
      adoptModelAsLaunchDefault: false
    }
    picks.push(pick)
  }
  return picks
}

// Claude Code keeps these to one session, so one costly chat never sets the level of every later one.
const CLAUDE_SESSION_ONLY_EFFORTS: readonly SessionOptionValue[] = ['max', 'ultracode']

/** Applies user picks; null means the saved selection stays unchanged. */
export function applyNativeChatSessionOptionSettingsMutation(
  persisted: PersistedNativeChatSessionOptions | null | undefined,
  mutation: NativeChatSessionOptionSettingsMutation,
  claudeAccountId: string | null = null
): PersistedNativeChatSessionOptions | null {
  if (mutation.type === 'apply-picks') {
    const { agent } = mutation
    if (!remembersInteractiveChatPicks(agent)) {
      return applyNativeChatSessionOptionPicks({
        persisted,
        agent,
        picks: mutation.picks
      })
    }
    const picks = mutation.picks.filter(
      ({ optionId, value }) =>
        optionId === 'model' ||
        (optionId === 'effort' &&
          !(agent === 'claude' && CLAUDE_SESSION_ONLY_EFFORTS.includes(value)))
    )
    const speed = mutation.explicitSpeed && codexSpeedPick(mutation)
    if (!picks.length && !speed) {
      return null
    }
    const saved = persisted?.[agent]
    const key = accountKey(claudeAccountId)
    const current = agent === 'claude' ? saved?.interactiveByAccount?.[key] : saved?.interactive
    const next = applyNativeChatSessionOptionPicks({
      persisted: { [agent]: current },
      agent,
      picks
    })
    if (agent === 'claude') {
      const interactiveByAccount = { ...saved?.interactiveByAccount, [key]: next[agent]! }
      return { ...persisted, claude: { ...saved, interactiveByAccount } }
    }
    // Keep the native tier on the bot. Only the new-chat preference crosses model catalogs.
    const tier = speed && typeof speed.value === 'string' ? speed.value : undefined
    const interactive = speed
      ? {
          ...next.codex,
          serviceTier:
            tier && tier !== 'default' && tier === mutation.fastServiceTier ? 'fast' : tier,
          fastMode: typeof speed.value === 'boolean' ? speed.value : undefined
        }
      : next.codex
    return { ...persisted, codex: { ...saved, interactive } }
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
