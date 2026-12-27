import { CUSTOM_AGENT_ID } from '../source-control/ai/generation/commit-message-agent-spec'
import { LOCAL_COMMIT_MESSAGE_HOST_KEY } from '../source-control/ai/generation/commit-message-host-key'
import {
  DEFAULT_SOURCE_CONTROL_ACTION_COMMAND_TEMPLATES,
  normalizeSourceControlAiActionDefaults,
  setSourceControlActionDefault
} from '../source-control/ai/recipes/source-control-ai-actions'
import {
  getDefaultSourceControlAiSettings,
  normalizeSourceControlAiSettings
} from '../source-control/ai/settings/source-control-ai-settings'
import type {
  SourceControlAiSettings,
  SourceControlAiSettingsPatch
} from '../source-control/ai/settings/source-control-ai-settings-types'
import type { GlobalSettings } from './global-settings-types'
import {
  HostChatNamingSettingsSchema,
  HostChatNamingUpdateSchema,
  MAX_CUSTOM_COMMAND_LENGTH,
  type HostChatNamingRecipe,
  type HostChatNamingSettings,
  type HostChatNamingUpdate
} from './host-chat-naming-schema'
import {
  copyModelChoice,
  mergeConversationNameModelChoice,
  mergeNestedByHostAndAgent,
  pickConversationNameRecipe,
  resolveInheritedModelChoice,
  sanitizeDiscoveredModelsByAgent,
  sanitizeLocalDiscoveredAt
} from './host-chat-naming-sanitize'

export { HostChatNamingUpdateSchema, type HostChatNamingSettings, type HostChatNamingUpdate }

/** Project this host's chat-naming configuration for paired Desktop Settings reads (#72122). */
export function projectHostChatNamingSettings(
  settings: Partial<Pick<GlobalSettings, 'sourceControlAi' | 'commitMessageAi'>>
): HostChatNamingSettings {
  const normalized = normalizeSourceControlAiSettings(
    settings.sourceControlAi,
    settings.commitMessageAi
  )
  const modelChoice = copyModelChoice(normalized.modelOverridesByOperation?.conversationName, true)
  const inheritedModelChoice = resolveInheritedModelChoice(normalized, settings.commitMessageAi)
  const discoveredByAgent = sanitizeDiscoveredModelsByAgent(normalized.discoveredModelsByAgent)
  const localDiscovered = sanitizeDiscoveredModelsByAgent(
    normalized.discoveredModelsByAgentByHost?.[LOCAL_COMMIT_MESSAGE_HOST_KEY]
  )
  const discoveredAt = sanitizeLocalDiscoveredAt(normalized.discoveredAtByAgentByHost)
  return {
    recipe: pickConversationNameRecipe(normalized.actions?.conversationName, true),
    ...(modelChoice ? { modelChoice } : {}),
    ...(normalized.agentId !== null ? { inheritedAgentId: normalized.agentId } : {}),
    ...(inheritedModelChoice ? { inheritedModelChoice } : {}),
    customAgentCommand: normalized.customAgentCommand.slice(0, MAX_CUSTOM_COMMAND_LENGTH),
    ...(discoveredByAgent ? { discoveredModelsByAgent: discoveredByAgent } : {}),
    ...(localDiscovered
      ? { discoveredModelsByAgentByHost: { [LOCAL_COMMIT_MESSAGE_HOST_KEY]: localDiscovered } }
      : {}),
    ...(discoveredAt ? { discoveredAtByAgentByHost: discoveredAt } : {})
  }
}

/** Project desktop chat-naming settings to push to a WSL host without wiping unrelated WSL custom commands, truncating executable fields, or sending desktop catalogs. */
export function projectWslHostChatNamingPush(
  settings: Partial<Pick<GlobalSettings, 'sourceControlAi' | 'commitMessageAi'>>
): HostChatNamingUpdate {
  const normalized = normalizeSourceControlAiSettings(
    settings.sourceControlAi,
    settings.commitMessageAi
  )
  const rawRecipe = pickConversationNameRecipe(normalized.actions?.conversationName, false)
  const hasArgs = Boolean(rawRecipe.agentArgs?.trim())
  // Match usesChatAgentForNaming + resolveActionRecipe: only inherit top-level agentId when CLI args trigger CLI naming without an explicit agent.
  const effectiveAgentId =
    rawRecipe.agentId !== undefined ? rawRecipe.agentId : hasArgs ? normalized.agentId : null
  const recipe: HostChatNamingRecipe = {
    agentId: effectiveAgentId,
    commandInputTemplate: rawRecipe.commandInputTemplate,
    agentArgs: rawRecipe.agentArgs ?? ''
  }
  const explicitModelChoice = copyModelChoice(
    normalized.modelOverridesByOperation?.conversationName,
    true
  )
  const hasCustomRecipe =
    effectiveAgentId !== null ||
    hasArgs ||
    explicitModelChoice !== undefined ||
    (rawRecipe.commandInputTemplate ?? '').trim() !==
      DEFAULT_SOURCE_CONTROL_ACTION_COMMAND_TEMPLATES.conversationName
  const inheritedModelChoice = hasCustomRecipe
    ? resolveInheritedModelChoice(normalized, settings.commitMessageAi)
    : undefined
  // A host entry outranks selectedModelByAgent, so an inherited one must not survive an explicit pick.
  const inheritedLocalModels = Object.entries(
    inheritedModelChoice?.selectedModelByAgentByHost?.[LOCAL_COMMIT_MESSAGE_HOST_KEY] ?? {}
  ).filter(([agentId]) => !Object.hasOwn(explicitModelChoice?.selectedModelByAgent ?? {}, agentId))
  const mergedLocalByHost = {
    ...Object.fromEntries(inheritedLocalModels),
    ...explicitModelChoice?.selectedModelByAgentByHost?.[LOCAL_COMMIT_MESSAGE_HOST_KEY]
  }
  const effectiveModelChoice = hasCustomRecipe
    ? copyModelChoice(
        {
          selectedModelByAgent: {
            ...inheritedModelChoice?.selectedModelByAgent,
            ...explicitModelChoice?.selectedModelByAgent
          },
          ...(Object.keys(mergedLocalByHost).length > 0
            ? { selectedModelByAgentByHost: { [LOCAL_COMMIT_MESSAGE_HOST_KEY]: mergedLocalByHost } }
            : {}),
          selectedThinkingByModel: {
            ...inheritedModelChoice?.selectedThinkingByModel,
            ...explicitModelChoice?.selectedThinkingByModel
          }
        },
        true
      )
    : undefined
  return {
    recipe,
    modelChoice: effectiveModelChoice ?? null,
    // Only overwrite the shared customAgentCommand on WSL when desktop's effective chat-naming agent is 'custom'.
    ...(effectiveAgentId === CUSTOM_AGENT_ID
      ? { customAgentCommand: normalized.customAgentCommand }
      : {})
  }
}

/** Read validated `chatNaming` from a host's `settings.get` reply; undefined on older hosts. */
export function readHostChatNamingSettings(
  settings: Readonly<Record<string, unknown>>
): HostChatNamingSettings | undefined {
  if (!Object.hasOwn(settings, 'chatNaming') || settings.chatNaming === undefined) {
    return undefined
  }
  const parsed = HostChatNamingSettingsSchema.safeParse(settings.chatNaming)
  return parsed.success ? parsed.data : undefined
}

/** Merge a paired `chatNaming` update into `sourceControlAi` without disturbing unrelated actions or sibling agents. */
export function applyHostChatNamingUpdate(
  beforeSettings: Partial<Pick<GlobalSettings, 'sourceControlAi' | 'commitMessageAi'>>,
  update: HostChatNamingUpdate
): SourceControlAiSettings {
  const current = normalizeSourceControlAiSettings(
    beforeSettings.sourceControlAi,
    beforeSettings.commitMessageAi
  )
  let actions = current.actions
  if (update.recipe !== undefined) {
    const normalizedPatch = normalizeSourceControlAiActionDefaults({
      conversationName: update.recipe
    })?.conversationName
    actions = setSourceControlActionDefault(current.actions, 'conversationName', {
      ...(update.recipe.agentId !== undefined ? { agentId: normalizedPatch?.agentId ?? null } : {}),
      ...(update.recipe.commandInputTemplate !== undefined
        ? {
            commandInputTemplate:
              normalizedPatch?.commandInputTemplate ??
              DEFAULT_SOURCE_CONTROL_ACTION_COMMAND_TEMPLATES.conversationName
          }
        : {}),
      ...(update.recipe.agentArgs !== undefined
        ? { agentArgs: normalizedPatch?.agentArgs ?? '' }
        : {})
    })
  }
  let modelOverridesByOperation = current.modelOverridesByOperation
  if (update.modelChoice !== undefined) {
    const nextOverrides = { ...current.modelOverridesByOperation }
    const mergedChoice = mergeConversationNameModelChoice(
      current.modelOverridesByOperation?.conversationName,
      update.modelChoice
    )
    if (mergedChoice) {
      nextOverrides.conversationName = mergedChoice
    } else {
      delete nextOverrides.conversationName
    }
    modelOverridesByOperation = Object.keys(nextOverrides).length > 0 ? nextOverrides : undefined
  }
  return {
    ...current,
    actions,
    modelOverridesByOperation,
    ...(update.customAgentCommand !== undefined
      ? { customAgentCommand: update.customAgentCommand }
      : {}),
    ...(update.discoveredModelsByAgent !== undefined
      ? {
          discoveredModelsByAgent: {
            ...current.discoveredModelsByAgent,
            ...structuredClone(update.discoveredModelsByAgent)
          }
        }
      : {}),
    ...(update.discoveredModelsByAgentByHost !== undefined
      ? {
          discoveredModelsByAgentByHost: mergeNestedByHostAndAgent(
            current.discoveredModelsByAgentByHost,
            update.discoveredModelsByAgentByHost
          )
        }
      : {}),
    ...(update.discoveredAtByAgentByHost !== undefined
      ? {
          discoveredAtByAgentByHost: mergeNestedByHostAndAgent(
            current.discoveredAtByAgentByHost,
            update.discoveredAtByAgentByHost
          )
        }
      : {})
  }
}

/** Materialize a normalized `SourceControlAiSettings` view for Settings UI controls editing a remote host. */
export function sourceControlAiSettingsFromHostChatNaming(
  chatNaming: HostChatNamingSettings
): SourceControlAiSettings {
  const defaults = getDefaultSourceControlAiSettings()
  const modelChoice = copyModelChoice(chatNaming.modelChoice)
  const inherited = chatNaming.inheritedModelChoice
  return normalizeSourceControlAiSettings({
    ...defaults,
    agentId: chatNaming.inheritedAgentId ?? null,
    selectedModelByAgent: inherited?.selectedModelByAgent
      ? { ...inherited.selectedModelByAgent }
      : {},
    selectedModelByAgentByHost: inherited?.selectedModelByAgentByHost
      ? structuredClone(inherited.selectedModelByAgentByHost)
      : {},
    selectedThinkingByModel: inherited?.selectedThinkingByModel
      ? { ...inherited.selectedThinkingByModel }
      : {},
    actions: {
      ...defaults.actions,
      conversationName: pickConversationNameRecipe(chatNaming.recipe)
    },
    ...(modelChoice ? { modelOverridesByOperation: { conversationName: modelChoice } } : {}),
    customAgentCommand: chatNaming.customAgentCommand,
    ...(chatNaming.discoveredModelsByAgent
      ? { discoveredModelsByAgent: structuredClone(chatNaming.discoveredModelsByAgent) }
      : {}),
    ...(chatNaming.discoveredModelsByAgentByHost
      ? { discoveredModelsByAgentByHost: structuredClone(chatNaming.discoveredModelsByAgentByHost) }
      : {}),
    ...(chatNaming.discoveredAtByAgentByHost
      ? { discoveredAtByAgentByHost: structuredClone(chatNaming.discoveredAtByAgentByHost) }
      : {})
  })
}

/** Convert a `SourceControlAiSettingsPatch` emitted by the chat naming UI into a minimal diff-only `HostChatNamingUpdate`. */
export function hostChatNamingUpdateFromSourceControlAiPatch(
  current: HostChatNamingSettings,
  patch: SourceControlAiSettingsPatch
): HostChatNamingUpdate {
  const base = sourceControlAiSettingsFromHostChatNaming(current)
  const resolved = typeof patch === 'function' ? patch(base) : patch
  const update: HostChatNamingUpdate = {}
  if (resolved.actions && Object.hasOwn(resolved.actions, 'conversationName')) {
    const prevRecipe = pickConversationNameRecipe(base.actions?.conversationName)
    const nextRecipe = pickConversationNameRecipe(resolved.actions.conversationName)
    const recipeDiff: HostChatNamingRecipe = {}
    if ((nextRecipe.agentId ?? null) !== (prevRecipe.agentId ?? null)) {
      recipeDiff.agentId = nextRecipe.agentId ?? null
    }
    if (nextRecipe.commandInputTemplate !== prevRecipe.commandInputTemplate) {
      recipeDiff.commandInputTemplate = nextRecipe.commandInputTemplate
    }
    if ((nextRecipe.agentArgs ?? '') !== (prevRecipe.agentArgs ?? '')) {
      recipeDiff.agentArgs = nextRecipe.agentArgs ?? ''
    }
    if (Object.keys(recipeDiff).length > 0) {
      update.recipe = recipeDiff
    }
  }
  if (
    resolved.modelOverridesByOperation &&
    Object.hasOwn(resolved.modelOverridesByOperation, 'conversationName')
  ) {
    update.modelChoice =
      copyModelChoice(resolved.modelOverridesByOperation.conversationName, true) ?? null
  }
  if (resolved.customAgentCommand !== undefined) {
    update.customAgentCommand = resolved.customAgentCommand
  }
  if (resolved.discoveredModelsByAgent !== undefined) {
    const clean = sanitizeDiscoveredModelsByAgent(resolved.discoveredModelsByAgent)
    if (clean) {
      update.discoveredModelsByAgent = clean
    }
  }
  if (resolved.discoveredModelsByAgentByHost !== undefined) {
    const localClean = sanitizeDiscoveredModelsByAgent(
      resolved.discoveredModelsByAgentByHost[LOCAL_COMMIT_MESSAGE_HOST_KEY]
    )
    if (localClean) {
      update.discoveredModelsByAgentByHost = { [LOCAL_COMMIT_MESSAGE_HOST_KEY]: localClean }
    }
  }
  if (resolved.discoveredAtByAgentByHost !== undefined) {
    const cleanAt = sanitizeLocalDiscoveredAt(resolved.discoveredAtByAgentByHost)
    if (cleanAt) {
      update.discoveredAtByAgentByHost = cleanAt
    }
  }
  return update
}
