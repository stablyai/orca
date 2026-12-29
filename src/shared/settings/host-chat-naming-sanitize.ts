import { isTuiAgent } from '../agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../agent-launch/catalog/tui-agent'
import type { CommitMessageAiModelCapability } from '../source-control/ai/generation/commit-message-ai-types'
import { LOCAL_COMMIT_MESSAGE_HOST_KEY } from '../source-control/ai/generation/commit-message-host-key'
import {
  DEFAULT_SOURCE_CONTROL_ACTION_COMMAND_TEMPLATES,
  type SourceControlActionRecipe
} from '../source-control/ai/recipes/source-control-ai-actions'
import type {
  SourceControlAiModelChoice,
  SourceControlAiSettings
} from '../source-control/ai/settings/source-control-ai-settings-types'
import type { GlobalSettings } from './global-settings-types'
import {
  MAX_AGENT_ARGS_LENGTH,
  MAX_DISCOVERED_MODELS_PER_AGENT,
  MAX_MODEL_ID_LENGTH,
  MAX_RECIPE_TEMPLATE_LENGTH,
  MAX_THINKING_LEVELS_PER_MODEL,
  isSafeChatNamingKey,
  type HostChatNamingRecipe
} from './host-chat-naming-schema'

export function pickConversationNameRecipe(
  recipe: SourceControlActionRecipe | undefined,
  truncate = false
): HostChatNamingRecipe {
  const template =
    recipe?.commandInputTemplate ?? DEFAULT_SOURCE_CONTROL_ACTION_COMMAND_TEMPLATES.conversationName
  return {
    ...(recipe?.agentId !== undefined ? { agentId: recipe.agentId } : {}),
    commandInputTemplate: truncate ? template.slice(0, MAX_RECIPE_TEMPLATE_LENGTH) : template,
    ...(recipe?.agentArgs !== undefined
      ? {
          agentArgs: truncate ? recipe.agentArgs.slice(0, MAX_AGENT_ARGS_LENGTH) : recipe.agentArgs
        }
      : {})
  }
}

export function mergeNestedByHostAndAgent<V>(
  current: Partial<Record<string, Partial<Record<TuiAgent, V>>>> | undefined,
  incoming: Partial<Record<string, Partial<Record<TuiAgent, V>>>> | undefined
): Partial<Record<string, Partial<Record<TuiAgent, V>>>> | undefined {
  if (!incoming) {
    return current
  }
  const merged: Partial<Record<string, Partial<Record<TuiAgent, V>>>> = { ...current }
  for (const [hostKey, agents] of Object.entries(incoming)) {
    if (!agents || !isSafeChatNamingKey(hostKey)) {
      continue
    }
    merged[hostKey] = { ...merged[hostKey], ...agents }
  }
  return Object.keys(merged).length > 0 ? merged : undefined
}

export function mergeConversationNameModelChoice(
  existing: SourceControlAiModelChoice | undefined,
  incoming: SourceControlAiModelChoice | null
): SourceControlAiModelChoice | undefined {
  // Preserve non-local host entries outside the editable local projection (#72122).
  const preservedHosts: Partial<Record<string, Partial<Record<TuiAgent, string>>>> = {}
  for (const [hostKey, agentMap] of Object.entries(existing?.selectedModelByAgentByHost ?? {})) {
    if (hostKey !== LOCAL_COMMIT_MESSAGE_HOST_KEY && agentMap) {
      preservedHosts[hostKey] = { ...agentMap }
    }
  }
  if (incoming === null) {
    return Object.keys(preservedHosts).length > 0
      ? { selectedModelByAgentByHost: preservedHosts }
      : undefined
  }
  const cleaned = copyModelChoice(incoming)
  const mergedByHost = {
    ...preservedHosts,
    ...cleaned?.selectedModelByAgentByHost
  }
  const next: SourceControlAiModelChoice = {
    ...(cleaned?.selectedModelByAgent
      ? { selectedModelByAgent: cleaned.selectedModelByAgent }
      : {}),
    ...(Object.keys(mergedByHost).length > 0 ? { selectedModelByAgentByHost: mergedByHost } : {}),
    ...(cleaned?.selectedThinkingByModel
      ? { selectedThinkingByModel: cleaned.selectedThinkingByModel }
      : {})
  }
  return Object.keys(next).length > 0 ? next : undefined
}

function sanitizeAgentModelMap(
  record: Partial<Record<TuiAgent, string>> | undefined
): Partial<Record<TuiAgent, string>> | undefined {
  if (!record) {
    return undefined
  }
  const next: Partial<Record<TuiAgent, string>> = {}
  for (const [agentId, modelId] of Object.entries(record)) {
    if (
      isTuiAgent(agentId) &&
      typeof modelId === 'string' &&
      modelId.length <= MAX_MODEL_ID_LENGTH
    ) {
      next[agentId] = modelId
    }
  }
  return Object.keys(next).length > 0 ? next : undefined
}

export function copyModelChoice(
  choice: SourceControlAiModelChoice | null | undefined,
  localHostOnly = false
): SourceControlAiModelChoice | undefined {
  if (!choice) {
    return undefined
  }
  const next: SourceControlAiModelChoice = {}
  const byAgent = sanitizeAgentModelMap(choice.selectedModelByAgent)
  if (byAgent) {
    next.selectedModelByAgent = byAgent
  }
  if (choice.selectedModelByAgentByHost) {
    const byHost: Partial<Record<string, Partial<Record<TuiAgent, string>>>> = {}
    for (const [hostKey, agentMap] of Object.entries(choice.selectedModelByAgentByHost)) {
      if (
        (localHostOnly && hostKey !== LOCAL_COMMIT_MESSAGE_HOST_KEY) ||
        !isSafeChatNamingKey(hostKey)
      ) {
        continue
      }
      const sanitized = sanitizeAgentModelMap(agentMap)
      if (sanitized) {
        byHost[hostKey] = sanitized
      }
    }
    if (Object.keys(byHost).length > 0) {
      next.selectedModelByAgentByHost = byHost
    }
  }
  if (choice.selectedThinkingByModel) {
    const thinking: Record<string, string> = {}
    for (const [modelId, level] of Object.entries(choice.selectedThinkingByModel)) {
      if (
        isSafeChatNamingKey(modelId) &&
        typeof level === 'string' &&
        level.length <= MAX_MODEL_ID_LENGTH
      ) {
        thinking[modelId] = level
      }
    }
    if (Object.keys(thinking).length > 0) {
      next.selectedThinkingByModel = thinking
    }
  }
  return Object.keys(next).length > 0 ? next : undefined
}

export function sanitizeDiscoveredModelsByAgent(
  record: Partial<Record<TuiAgent, CommitMessageAiModelCapability[]>> | undefined
): Partial<Record<TuiAgent, CommitMessageAiModelCapability[]>> | undefined {
  if (!record) {
    return undefined
  }
  const next: Partial<Record<TuiAgent, CommitMessageAiModelCapability[]>> = {}
  for (const [agentId, models] of Object.entries(record)) {
    if (!isTuiAgent(agentId) || !Array.isArray(models)) {
      continue
    }
    const clean: CommitMessageAiModelCapability[] = []
    for (const model of models) {
      if (clean.length >= MAX_DISCOVERED_MODELS_PER_AGENT) {
        break
      }
      if (
        !model ||
        typeof model.id !== 'string' ||
        typeof model.label !== 'string' ||
        model.id.length > MAX_MODEL_ID_LENGTH ||
        model.label.length > MAX_MODEL_ID_LENGTH
      ) {
        continue
      }
      const thinkingLevels = Array.isArray(model.thinkingLevels)
        ? model.thinkingLevels
            .filter(
              (level) =>
                level &&
                typeof level.id === 'string' &&
                typeof level.label === 'string' &&
                level.id.length <= MAX_MODEL_ID_LENGTH &&
                level.label.length <= MAX_MODEL_ID_LENGTH
            )
            .slice(0, MAX_THINKING_LEVELS_PER_MODEL)
            .map((level) => ({ id: level.id, label: level.label }))
        : undefined
      clean.push({
        id: model.id,
        label: model.label,
        ...(thinkingLevels ? { thinkingLevels } : {}),
        ...(typeof model.defaultThinkingLevel === 'string' &&
        model.defaultThinkingLevel.length <= MAX_MODEL_ID_LENGTH
          ? { defaultThinkingLevel: model.defaultThinkingLevel }
          : {}),
        ...(typeof model.isDefault === 'boolean' ? { isDefault: model.isDefault } : {})
      })
    }
    if (clean.length > 0) {
      next[agentId] = clean
    }
  }
  return Object.keys(next).length > 0 ? next : undefined
}

export function resolveInheritedModelChoice(
  normalized: SourceControlAiSettings,
  legacy: GlobalSettings['commitMessageAi'] | undefined
): SourceControlAiModelChoice | undefined {
  const byAgent = {
    ...legacy?.selectedModelByAgent,
    ...normalized.selectedModelByAgent
  }
  const modernLocal = normalized.selectedModelByAgentByHost?.[LOCAL_COMMIT_MESSAGE_HOST_KEY]
  const legacyLocal = legacy?.selectedModelByAgentByHost?.[LOCAL_COMMIT_MESSAGE_HOST_KEY]
  // Match resolveSelectedModel precedence: modern selectedModelByAgent outranks legacy local host entries.
  const localByHost: Partial<Record<string, string>> = { ...modernLocal }
  for (const [agentId, modelId] of Object.entries(legacyLocal ?? {})) {
    if (
      localByHost[agentId] === undefined &&
      !Object.hasOwn(normalized.selectedModelByAgent, agentId) &&
      modelId !== undefined
    ) {
      localByHost[agentId] = modelId
    }
  }
  const thinking = {
    ...legacy?.selectedThinkingByModel,
    ...normalized.selectedThinkingByModel
  }
  return copyModelChoice(
    {
      selectedModelByAgent: byAgent,
      ...(Object.keys(localByHost).length > 0
        ? { selectedModelByAgentByHost: { [LOCAL_COMMIT_MESSAGE_HOST_KEY]: localByHost } }
        : {}),
      selectedThinkingByModel: thinking
    },
    true
  )
}

export function sanitizeLocalDiscoveredAt(
  record: Partial<Record<string, Partial<Record<TuiAgent, number>>>> | undefined
): Partial<Record<string, Partial<Record<TuiAgent, number>>>> | undefined {
  const local = record?.[LOCAL_COMMIT_MESSAGE_HOST_KEY]
  if (!local) {
    return undefined
  }
  const next: Partial<Record<TuiAgent, number>> = {}
  for (const [agentId, timestamp] of Object.entries(local)) {
    if (
      isTuiAgent(agentId) &&
      typeof timestamp === 'number' &&
      Number.isFinite(timestamp) &&
      timestamp >= 0
    ) {
      next[agentId] = timestamp
    }
  }
  return Object.keys(next).length > 0 ? { [LOCAL_COMMIT_MESSAGE_HOST_KEY]: next } : undefined
}
