import { isGlobalAiTextAction } from './recipes/source-control-ai-actions'
import {
  CUSTOM_AGENT_ID,
  getCommitMessageAgentSpec,
  getCommitMessageModel,
  isCustomAgentId,
  isNamingOnlyTextAgent,
  listCommitMessageAgentCapabilities,
  resolveCommitMessageAgentChoice
} from './generation/commit-message-agent-spec'
import { LOCAL_COMMIT_MESSAGE_HOST_KEY } from './generation/commit-message-host-key'
import {
  textGenerationFailure,
  type TextGenerationFailureCode,
  type TextGenerationFailureFields
} from '../../text-generation/text-generation-failure-copy'
import type { GlobalSettings } from '../../settings/global-settings-types'
import type { Repo } from '../../repository/repo-types'
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'

import { projectSourceControlAiToLegacyCommitMessageAi as projectLegacySettings } from './settings/source-control-ai-legacy-projection'
import {
  getFreshAccountModelListing,
  getTextGenerationModels,
  listsAccountModels,
  resolveImplicitFallbackTextGenerationModel,
  resolveThinkingLevel,
  resolveUnchosenWorkspaceAgent,
  selectPersistedModelId,
  withSavedPlainModel
} from './settings/source-control-ai-model-selection'
import {
  resolveActionRecipeForTextOperation,
  resolveInstructionsFromNormalized,
  resolvePrCreationDefaults
} from './source-control-ai-operation-policy'
import { normalizeRepoSourceControlAiOverrides as normalizeRepoOverrides } from './settings/source-control-ai-repo-settings'
import { normalizeSourceControlAiSettings as normalizeSettings } from './settings/source-control-ai-settings'
import { hasActionAgentRecipe } from './recipes/source-control-ai-command-template'
import type {
  AiTextOperation,
  SourceControlAiModelChoice,
  SourceControlAiPrCreationDefaults
} from './settings/source-control-ai-settings-types'

export type ResolvedSourceControlAiGenerationParams = {
  agentId: TuiAgent | 'custom'
  model: string
  /** Orca passed its own default (spec.defaultModelId) because no available model was picked. */
  usesOrcaDefaultModel?: boolean
  thinkingLevel?: string
  customPrompt?: string
  commandInputTemplate?: string
  agentArgs?: string
  customAgentCommand?: string
  agentCommandOverride?: string
}

export type ResolvedSourceControlAiOperation = {
  enabled: boolean
  params: ResolvedSourceControlAiGenerationParams
  prCreationDefaults: Required<SourceControlAiPrCreationDefaults>
}

export type ResolveSourceControlAiResult =
  | { ok: true; value: ResolvedSourceControlAiOperation }
  | ({ ok: false } & TextGenerationFailureFields)

export type SourceControlAiSettingsInput = Partial<
  Pick<
    GlobalSettings,
    | 'defaultTuiAgent'
    | 'agentCmdOverrides'
    | 'commitMessageAi'
    | 'sourceControlAi'
    | 'disabledTuiAgents'
  >
>

type ResolveSourceControlAiInput = {
  settings: SourceControlAiSettingsInput
  repo?: Pick<Repo, 'sourceControlAi'> | null
  operation: AiTextOperation
  /** Agent running in the workspace; replaces the default agent when no agent was chosen. */
  workspaceAgent?: string
  discoveryHostKey?: string
  prCreationProductDefaults?: SourceControlAiPrCreationDefaults
}

const COMMAND_TEMPLATE_EMPTY = {
  commitMessage: 'commandTemplateEmptyCommitMessage',
  pullRequest: 'commandTemplateEmptyPullRequest',
  branchName: 'commandTemplateEmptyBranchName',
  conversationName: 'commandTemplateEmptyChatName',
  dictationCleanup: 'commandTemplateEmptyDictationCleanup'
} as const satisfies Record<AiTextOperation, TextGenerationFailureCode>

const AGENT_CANNOT_GENERATE = {
  commitMessage: 'agentCannotGenerateCommitMessage',
  pullRequest: 'agentCannotGeneratePullRequest',
  branchName: 'agentCannotGenerateBranchName',
  conversationName: 'agentCannotGenerateChatName',
  dictationCleanup: 'agentCannotGenerateDictationCleanup'
} as const satisfies Record<AiTextOperation, TextGenerationFailureCode>

// Each failure names the settings page where the action's agent is chosen.
const AGENT_UNSUPPORTED = {
  commitMessage: 'sourceControlAgentUnsupported',
  pullRequest: 'sourceControlAgentUnsupported',
  branchName: 'sourceControlAgentUnsupported',
  conversationName: 'chatNameAgentUnsupported',
  dictationCleanup: 'dictationCleanupAgentUnsupported'
} as const satisfies Record<AiTextOperation, TextGenerationFailureCode>

const CUSTOM_COMMAND_EMPTY = {
  commitMessage: 'sourceControlCustomCommandEmpty',
  pullRequest: 'sourceControlCustomCommandEmpty',
  branchName: 'sourceControlCustomCommandEmpty',
  conversationName: 'chatNameCustomCommandEmpty',
  // The custom command is set under Source Control AI for every action that isn't a chat name.
  dictationCleanup: 'sourceControlCustomCommandEmpty'
} as const satisfies Record<AiTextOperation, TextGenerationFailureCode>

function supportedAgentLabels(operation: AiTextOperation): string {
  return listCommitMessageAgentCapabilities(operation)
    .map((capability) => capability.label)
    .join(', ')
}

function resolveFailure(
  failure: TextGenerationFailureFields
): { ok: false } & TextGenerationFailureFields {
  return { ok: false, ...failure }
}

export function resolveSourceControlAiForOperation(
  input: ResolveSourceControlAiInput
): ResolveSourceControlAiResult {
  const legacy = input.settings.commitMessageAi
  const source = normalizeSettings(input.settings.sourceControlAi, legacy)
  const repoOverrides = isGlobalAiTextAction(input.operation)
    ? null
    : normalizeRepoOverrides(input.repo?.sourceControlAi)
  const agentUnsupported = (): { ok: false } & TextGenerationFailureFields =>
    resolveFailure(
      textGenerationFailure(AGENT_UNSUPPORTED[input.operation], {
        agents: supportedAgentLabels(input.operation)
      })
    )
  const prCreationDefaults = resolvePrCreationDefaults(
    source,
    repoOverrides,
    input.prCreationProductDefaults
  )
  const actionRecipe = resolveActionRecipeForTextOperation(source, repoOverrides, input.operation)
  if (!actionRecipe.commandInputTemplate.trim()) {
    return resolveFailure(textGenerationFailure(COMMAND_TEMPLATE_EMPTY[input.operation]))
  }
  const preferredAgent = hasActionAgentRecipe(actionRecipe) ? actionRecipe.agentId : source.agentId
  const hostKey = input.discoveryHostKey ?? LOCAL_COMMIT_MESSAGE_HOST_KEY
  const defaultAgent = resolveCommitMessageAgentChoice(
    preferredAgent,
    input.settings.defaultTuiAgent,
    input.settings.disabledTuiAgents
  )
  const agentChoice =
    resolveUnchosenWorkspaceAgent({
      ...input,
      source,
      repoOverrides,
      hostKey,
      recipe: actionRecipe,
      defaultAgent
    }) ?? defaultAgent
  if (!agentChoice) {
    return agentUnsupported()
  }

  const customAgentCommand =
    repoOverrides?.customAgentCommand?.trim() || source.customAgentCommand.trim()
  const commonParams = {
    customPrompt: resolveInstructionsFromNormalized(
      source,
      repoOverrides,
      input.operation,
      legacy?.customPrompt
    ),
    commandInputTemplate: actionRecipe.commandInputTemplate,
    ...(actionRecipe.agentArgs !== undefined ? { agentArgs: actionRecipe.agentArgs } : {})
  }
  if (isCustomAgentId(agentChoice)) {
    if (!customAgentCommand) {
      return resolveFailure(textGenerationFailure(CUSTOM_COMMAND_EMPTY[input.operation]))
    }
    return {
      ok: true,
      value: {
        enabled: true,
        params: {
          agentId: CUSTOM_AGENT_ID,
          model: '',
          ...commonParams,
          customAgentCommand
        },
        prCreationDefaults
      }
    }
  }

  const actionAgentId = actionRecipe.agentId ?? agentChoice
  const resolvedAgent =
    actionAgentId === agentChoice
      ? agentChoice
      : resolveCommitMessageAgentChoice(
          actionAgentId,
          input.settings.defaultTuiAgent,
          input.settings.disabledTuiAgents
        )
  if (!resolvedAgent || isCustomAgentId(resolvedAgent)) {
    return agentUnsupported()
  }
  const spec = getCommitMessageAgentSpec(resolvedAgent)
  if (!spec || (input.operation !== 'conversationName' && isNamingOnlyTextAgent(resolvedAgent))) {
    return resolveFailure(
      textGenerationFailure(AGENT_CANNOT_GENERATE[input.operation], {
        agent: spec?.label ?? resolvedAgent,
        agents: supportedAgentLabels(input.operation)
      })
    )
  }
  const listing = getFreshAccountModelListing(source, legacy, hostKey, resolvedAgent)
  const configDefaultModel = spec.models.find((candidate) => candidate.id === 'default')
  const models =
    listing ?? getTextGenerationModels(spec.models, source, legacy, hostKey, resolvedAgent)
  // Without a fresh account listing a pick may be newer than Orca knows; Codex's refusal retry covers a bad one.
  const runsUnlistedPicks = !listing && listsAccountModels(resolvedAgent)
  const persistedModelId = selectPersistedModelId({
    source,
    legacy,
    repoOverrides,
    operation: input.operation,
    hostKey,
    agentId: resolvedAgent,
    // Only an account listing skips a pick; explicit Config default stays selectable so users can inherit CLI config.
    isAvailable: (modelId) =>
      !listing ||
      (modelId === 'default' && configDefaultModel !== undefined) ||
      listing.some((candidate) => candidate.id === modelId)
  })
  const listedModels = withSavedPlainModel(models, resolvedAgent, persistedModelId)
  const pickedModel =
    (persistedModelId === 'default' ? configDefaultModel : undefined) ??
    listedModels.find((candidate) => candidate.id === persistedModelId) ??
    (runsUnlistedPicks && persistedModelId
      ? getCommitMessageModel(resolvedAgent, persistedModelId)
      : undefined)
  // An account listing without Orca's default runs the listing's own default, else its first concrete model.
  const model =
    pickedModel ??
    (listing
      ? resolveImplicitFallbackTextGenerationModel(models, spec.defaultModelId)
      : (models.find((candidate) => candidate.id === spec.defaultModelId) ??
        getCommitMessageModel(resolvedAgent, spec.defaultModelId)))
  if (!model) {
    return resolveFailure(textGenerationFailure('noModelForAgent', { label: spec.label }))
  }
  const thinkingLevel = resolveThinkingLevel({
    model,
    source,
    legacy,
    repoOverrides,
    operation: input.operation,
    agentId: resolvedAgent
  })
  const agentCommandOverride = input.settings.agentCmdOverrides?.[resolvedAgent]?.trim()
  return {
    ok: true,
    value: {
      enabled: true,
      params: {
        agentId: resolvedAgent,
        model: model.id,
        ...(pickedModel ? {} : { usesOrcaDefaultModel: true }),
        thinkingLevel,
        ...commonParams,
        ...(customAgentCommand ? { customAgentCommand } : {}),
        ...(agentCommandOverride ? { agentCommandOverride } : {})
      },
      prCreationDefaults
    }
  }
}

/** Keep what a model-only clear keeps: effort stays saved per model. */
function withoutModelPick(
  choice: SourceControlAiModelChoice | undefined
): SourceControlAiModelChoice | undefined {
  return choice?.selectedThinkingByModel
    ? { selectedThinkingByModel: choice.selectedThinkingByModel }
    : undefined
}

/** Resolve what clearing the card's model runs, through the generation path and legacy mirror. */
export function resolveSourceControlAiActionModelDefault(
  input: ResolveSourceControlAiInput,
  scope: 'global' | 'repo' = 'global'
): ResolveSourceControlAiResult {
  const source = normalizeSettings(input.settings.sourceControlAi, input.settings.commitMessageAi)
  const modelOverridesByOperation = { ...source.modelOverridesByOperation }
  if (scope === 'global') {
    modelOverridesByOperation[input.operation] = withoutModelPick(
      modelOverridesByOperation[input.operation]
    )
  }
  const repoOverrides = { ...input.repo?.sourceControlAi?.modelOverridesByOperation }
  if (!isGlobalAiTextAction(input.operation)) {
    repoOverrides[input.operation] =
      scope === 'repo' ? withoutModelPick(repoOverrides[input.operation]) : undefined
  }
  const inheritedSource = { ...source, modelOverridesByOperation }
  return resolveSourceControlAiForOperation({
    ...input,
    settings: {
      ...input.settings,
      sourceControlAi: inheritedSource,
      // Refresh the legacy mirror just as clearing the commit choice in a save would.
      commitMessageAi: projectLegacySettings(inheritedSource, input.settings.commitMessageAi)
    },
    repo: {
      sourceControlAi: { ...input.repo?.sourceControlAi, modelOverridesByOperation: repoOverrides }
    }
  })
}
