import { isGlobalAiTextAction } from '../recipes/source-control-ai-actions'
import type {
  CommitMessageAiSettings,
  CommitMessageAiModelCapability
} from '../generation/commit-message-ai-types'
import { LOCAL_COMMIT_MESSAGE_HOST_KEY } from '../generation/commit-message-host-key'
import { getCommitMessageAgentSpec } from '../generation/commit-message-agent-spec'
import { baseModelId } from '../../../agent-session/options/model-catalog/model-id-label'
import type { TuiAgent } from '../../../agent-launch/catalog/tui-agent'
import type {
  RepoSourceControlAiOverrides,
  SourceControlAiModelChoice,
  AiTextOperation,
  SourceControlAiSettings
} from './source-control-ai-settings-types'

export function readSourceControlAiModelChoiceForHost(
  choice: SourceControlAiModelChoice | null | undefined,
  hostKey: string,
  agentId: TuiAgent
): string | undefined {
  return (
    choice?.selectedModelByAgentByHost?.[hostKey]?.[agentId] ??
    (hostKey === LOCAL_COMMIT_MESSAGE_HOST_KEY
      ? choice?.selectedModelByAgent?.[agentId]
      : undefined)
  )
}

export function mergeSelectedModelByAgentByHost(
  base: Partial<Record<string, Partial<Record<TuiAgent, string>>>> | undefined,
  override: Partial<Record<string, Partial<Record<TuiAgent, string>>>> | undefined
): Partial<Record<string, Partial<Record<TuiAgent, string>>>> {
  const merged = base === undefined ? {} : structuredClone(base)
  for (const [hostKey, hostModels] of Object.entries(override ?? {})) {
    merged[hostKey] = { ...merged[hostKey], ...hostModels }
  }
  return merged
}

export function getDiscoveredModels(
  source: SourceControlAiSettings,
  legacy: CommitMessageAiSettings | null | undefined,
  hostKey: string,
  agentId: TuiAgent
): CommitMessageAiModelCapability[] {
  return (
    source.discoveredModelsByAgentByHost?.[hostKey]?.[agentId] ??
    (hostKey === LOCAL_COMMIT_MESSAGE_HOST_KEY
      ? (source.discoveredModelsByAgent?.[agentId] ??
        legacy?.discoveredModelsByAgentByHost?.[hostKey]?.[agentId] ??
        legacy?.discoveredModelsByAgent?.[agentId] ??
        [])
      : (legacy?.discoveredModelsByAgentByHost?.[hostKey]?.[agentId] ?? []))
  )
}

/** Discovered models as settings keep them per host: an alias row's resolved model is read live, and
 *  `hidden` describes one workspace. */
export function savedDiscoveredModels(
  models: readonly (CommitMessageAiModelCapability & {
    resolvedModel?: string
    hidden?: boolean
  })[]
): CommitMessageAiModelCapability[] {
  return models.map(({ resolvedModel: _resolvedModel, hidden: _hidden, ...model }) => model)
}

/** Save a host's discovered models where generation, and older builds, read them. */
export function withDiscoveredModels(
  config: SourceControlAiSettings,
  agentId: TuiAgent,
  discovered: CommitMessageAiModelCapability[],
  hostKey: string,
  listedAt = Date.now()
): Pick<
  SourceControlAiSettings,
  'discoveredModelsByAgent' | 'discoveredModelsByAgentByHost' | 'discoveredAtByAgentByHost'
> {
  const models = savedDiscoveredModels(discovered)
  return {
    discoveredAtByAgentByHost: {
      ...config.discoveredAtByAgentByHost,
      [hostKey]: { ...config.discoveredAtByAgentByHost?.[hostKey], [agentId]: listedAt }
    },
    discoveredModelsByAgent:
      hostKey === LOCAL_COMMIT_MESSAGE_HOST_KEY
        ? { ...config.discoveredModelsByAgent, [agentId]: models }
        : config.discoveredModelsByAgent,
    discoveredModelsByAgentByHost: {
      ...config.discoveredModelsByAgentByHost,
      [hostKey]: { ...config.discoveredModelsByAgentByHost?.[hostKey], [agentId]: models }
    }
  }
}

/** A recent account listing for the host, or null when none bounds what runs. */
export function getFreshAccountModelListing(
  source: SourceControlAiSettings,
  legacy: CommitMessageAiSettings | null | undefined,
  hostKey: string,
  agentId: TuiAgent
): CommitMessageAiModelCapability[] | null {
  // Codex's model/list is the signed-in account's own list, so a fresh one bounds what runs; an older
  // one may be another login's or predate a new model, and Codex's refusal retry covers that case.
  const listedAt = source.discoveredAtByAgentByHost?.[hostKey]?.[agentId]
  if (
    !listsAccountModels(agentId) ||
    listedAt === undefined ||
    Date.now() - listedAt >= ACCOUNT_LISTING_FRESH_MS
  ) {
    return null
  }
  const discovered = getDiscoveredModels(source, legacy, hostKey, agentId)
  return discovered.length > 0 ? discovered : null
}

/** The models generation can run for an agent on a host, in its lookup order: spec, then saved discovery. */
export function getTextGenerationModels<T extends CommitMessageAiModelCapability>(
  specModels: readonly T[],
  source: SourceControlAiSettings,
  legacy: CommitMessageAiSettings | null | undefined,
  hostKey: string,
  agentId: TuiAgent
): (T | CommitMessageAiModelCapability)[] {
  const listing = getFreshAccountModelListing(source, legacy, hostKey, agentId)
  if (listing) {
    return listing
  }
  const discovered = getDiscoveredModels(source, legacy, hostKey, agentId)
  const specIds = new Set(specModels.map((model) => model.id))
  return [...specModels, ...discovered.filter((model) => !specIds.has(model.id))]
}

/** Claude's listing can replace a saved id with the same model's row in another window (`[1m]`). */
export function listingReplacesSavedModel(
  models: readonly { id: string }[],
  agentId: TuiAgent,
  savedId: string,
  modelId: string
): boolean {
  return (
    agentId === 'claude' &&
    baseModelId(savedId) === baseModelId(modelId) &&
    !models.some((model) => model.id === savedId)
  )
}

/** The row a saved pick runs: its own, else the one that replaced it. */
export function findSavedModel<T extends { id: string }>(
  models: readonly T[],
  agentId: TuiAgent,
  savedId: string
): T | undefined {
  return (
    models.find((model) => model.id === savedId) ??
    models.find((model) => listingReplacesSavedModel(models, agentId, savedId, model.id))
  )
}

/** The effort saved for a row, under its own id or one it replaced. */
export function savedThinkingLevel(
  levelsByModel: Partial<Record<string, string>> | undefined,
  models: readonly { id: string }[],
  agentId: TuiAgent,
  modelId: string
): string | undefined {
  return (
    levelsByModel?.[modelId] ??
    Object.entries(levelsByModel ?? {}).find(([savedId]) =>
      listingReplacesSavedModel(models, agentId, savedId, modelId)
    )?.[1]
  )
}

// The settings picker re-lists on open, so a day bounds how long a login switch can hide a model.
const ACCOUNT_LISTING_FRESH_MS = 24 * 60 * 60 * 1000

/** Whether the agent lists the signed-in account's models (Codex's app-server `model/list`). */
export function listsAccountModels(agentId: TuiAgent): boolean {
  const discovery = getCommitMessageAgentSpec(agentId)?.modelDiscovery
  return discovery !== undefined && 'listing' in discovery
}

// Dictated text waits on cleanup before it lands, so cleanup starts on each agent's quickest model.
const DICTATION_CLEANUP_MODEL_BY_AGENT: Partial<Record<TuiAgent, string>> = {
  claude: 'haiku',
  codex: 'gpt-5.4-mini'
}

function operationDefaultModelId(
  operation: AiTextOperation,
  agentId: TuiAgent
): string | undefined {
  return operation === 'dictationCleanup' ? DICTATION_CLEANUP_MODEL_BY_AGENT[agentId] : undefined
}

/** The nearest saved pick the host can run; a pick it can't run falls through to the next level. */
export function selectPersistedModelId(args: {
  source: SourceControlAiSettings
  legacy: CommitMessageAiSettings | null | undefined
  repoOverrides: RepoSourceControlAiOverrides | null | undefined
  operation: AiTextOperation
  hostKey: string
  agentId: TuiAgent
  isAvailable: (modelId: string) => boolean
}): string | undefined {
  const { source, legacy, repoOverrides, operation, hostKey, agentId } = args
  const picks = [
    isGlobalAiTextAction(operation)
      ? undefined
      : readSourceControlAiModelChoiceForHost(
          repoOverrides?.modelOverridesByOperation?.[operation],
          hostKey,
          agentId
        ),
    readSourceControlAiModelChoiceForHost(
      source.modelOverridesByOperation?.[operation],
      hostKey,
      agentId
    ),
    operationDefaultModelId(operation, agentId),
    readSourceControlAiModelChoiceForHost(
      {
        selectedModelByAgent: source.selectedModelByAgent,
        selectedModelByAgentByHost: source.selectedModelByAgentByHost
      },
      hostKey,
      agentId
    ),
    legacy?.selectedModelByAgentByHost?.[hostKey]?.[agentId],
    hostKey === LOCAL_COMMIT_MESSAGE_HOST_KEY ? legacy?.selectedModelByAgent?.[agentId] : undefined
  ]
  return picks.find((pick) => pick !== undefined && args.isAvailable(pick))
}

export function resolveThinkingLevel(args: {
  model: CommitMessageAiModelCapability
  models: readonly CommitMessageAiModelCapability[]
  source: SourceControlAiSettings
  legacy: CommitMessageAiSettings | null | undefined
  repoOverrides: RepoSourceControlAiOverrides | null | undefined
  operation: AiTextOperation
  agentId: TuiAgent
}): string | undefined {
  const { model, models, source, legacy, repoOverrides, operation, agentId } = args
  if (!model.thinkingLevels?.length) {
    return undefined
  }
  const saved = (levelsByModel: Partial<Record<string, string>> | undefined) =>
    savedThinkingLevel(levelsByModel, models, agentId, model.id)
  const operationLevel =
    (isGlobalAiTextAction(operation)
      ? undefined
      : saved(repoOverrides?.modelOverridesByOperation?.[operation]?.selectedThinkingByModel)) ??
    saved(source.modelOverridesByOperation?.[operation]?.selectedThinkingByModel)
  // An operation's own default model ignores effort picked for commit messages.
  const persisted =
    model.id === operationDefaultModelId(operation, agentId)
      ? operationLevel
      : (operationLevel ??
        saved(source.selectedThinkingByModel) ??
        saved(legacy?.selectedThinkingByModel))
  return model.thinkingLevels.some((level) => level.id === persisted)
    ? persisted
    : model.defaultThinkingLevel
}
