import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { isTuiAgent } from '../agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../agent-launch/catalog/tui-agent'
import {
  isCustomAgentId,
  type CustomAgentId
} from '../source-control/ai/generation/commit-message-agent-spec'
import type { CommitMessageAiModelCapability } from '../source-control/ai/generation/commit-message-ai-types'
import type { SourceControlActionRecipe } from '../source-control/ai/recipes/source-control-ai-actions'
import type { SourceControlAiModelChoice } from '../source-control/ai/settings/source-control-ai-settings-types'

export const MAX_RECIPE_TEMPLATE_LENGTH = 32_768
export const MAX_AGENT_ARGS_LENGTH = 4_096
export const MAX_CUSTOM_COMMAND_LENGTH = 4_096
export const MAX_RECORD_KEY_LENGTH = 256
export const MAX_MODEL_ID_LENGTH = 256
export const MAX_DISCOVERED_MODELS_PER_AGENT = 2_000
export const MAX_THINKING_LEVELS_PER_MODEL = 32

export function isSafeChatNamingKey(key: string): boolean {
  return (
    key.length > 0 &&
    key.length <= MAX_RECORD_KEY_LENGTH &&
    key !== '__proto__' &&
    key !== 'constructor' &&
    key !== 'prototype'
  )
}

const SafeKeySchema = lazyZodSchema(() => z.string().refine(isSafeChatNamingKey, 'Invalid key'))

const TuiAgentKeySchema = lazyZodSchema(() =>
  z.string().refine((value): value is TuiAgent => isTuiAgent(value), 'Invalid agent id')
)

const RecipeAgentIdSchema = lazyZodSchema(() =>
  z
    .union([
      z.null(),
      z
        .string()
        .refine(
          (value): value is TuiAgent | CustomAgentId => isTuiAgent(value) || isCustomAgentId(value),
          'Invalid naming agent id'
        )
    ])
    .optional()
)

const HostChatNamingRecipeSchema = lazyZodSchema(() =>
  z
    .object({
      agentId: RecipeAgentIdSchema,
      commandInputTemplate: z.string().max(MAX_RECIPE_TEMPLATE_LENGTH).optional(),
      agentArgs: z.string().max(MAX_AGENT_ARGS_LENGTH).optional()
    })
    .strict()
)

const AgentModelRecordSchema = lazyZodSchema(() =>
  z.record(TuiAgentKeySchema, z.string().max(MAX_MODEL_ID_LENGTH))
)

const HostChatNamingModelChoiceSchema = lazyZodSchema(() =>
  z
    .object({
      selectedModelByAgent: AgentModelRecordSchema.optional(),
      selectedModelByAgentByHost: z.record(SafeKeySchema, AgentModelRecordSchema).optional(),
      selectedThinkingByModel: z
        .record(SafeKeySchema, z.string().max(MAX_MODEL_ID_LENGTH))
        .optional()
    })
    .strict()
)

const DiscoveredModelCapabilitySchema = lazyZodSchema(() =>
  z
    .object({
      id: z.string().max(MAX_MODEL_ID_LENGTH),
      label: z.string().max(MAX_MODEL_ID_LENGTH),
      thinkingLevels: z
        .array(
          z
            .object({
              id: z.string().max(MAX_MODEL_ID_LENGTH),
              label: z.string().max(MAX_MODEL_ID_LENGTH)
            })
            .strict()
        )
        .max(MAX_THINKING_LEVELS_PER_MODEL)
        .optional(),
      defaultThinkingLevel: z.string().max(MAX_MODEL_ID_LENGTH).optional(),
      isDefault: z.boolean().optional()
    })
    .strict()
)

const DiscoveredModelsByAgentSchema = lazyZodSchema(() =>
  z.record(
    TuiAgentKeySchema,
    z.array(DiscoveredModelCapabilitySchema).max(MAX_DISCOVERED_MODELS_PER_AGENT)
  )
)

const DiscoveredAtByHostSchema = lazyZodSchema(() =>
  z.record(SafeKeySchema, z.record(TuiAgentKeySchema, z.number().finite().nonnegative()))
)

export const HostChatNamingSettingsSchema = lazyZodSchema(() =>
  z
    .object({
      recipe: HostChatNamingRecipeSchema,
      modelChoice: HostChatNamingModelChoiceSchema.nullable().optional(),
      inheritedAgentId: RecipeAgentIdSchema,
      inheritedModelChoice: HostChatNamingModelChoiceSchema.optional(),
      customAgentCommand: z.string().max(MAX_CUSTOM_COMMAND_LENGTH),
      discoveredModelsByAgent: DiscoveredModelsByAgentSchema.optional(),
      discoveredModelsByAgentByHost: z
        .record(SafeKeySchema, DiscoveredModelsByAgentSchema)
        .optional(),
      discoveredAtByAgentByHost: DiscoveredAtByHostSchema.optional()
    })
    .strict()
)

export const HostChatNamingUpdateSchema = lazyZodSchema(() =>
  z
    .object({
      recipe: HostChatNamingRecipeSchema.optional(),
      modelChoice: HostChatNamingModelChoiceSchema.nullable().optional(),
      customAgentCommand: z.string().max(MAX_CUSTOM_COMMAND_LENGTH).optional(),
      discoveredModelsByAgent: DiscoveredModelsByAgentSchema.optional(),
      discoveredModelsByAgentByHost: z
        .record(SafeKeySchema, DiscoveredModelsByAgentSchema)
        .optional(),
      discoveredAtByAgentByHost: DiscoveredAtByHostSchema.optional()
    })
    .strict()
)

export type HostChatNamingRecipe = Pick<
  SourceControlActionRecipe,
  'agentId' | 'commandInputTemplate' | 'agentArgs'
>

export type HostChatNamingSettings = {
  recipe: HostChatNamingRecipe
  modelChoice?: SourceControlAiModelChoice | null
  /** Host's top-level agent & model/thinking defaults (read-only) so remote pickers match actual generation. */
  inheritedAgentId?: TuiAgent | CustomAgentId | null
  inheritedModelChoice?: SourceControlAiModelChoice
  customAgentCommand: string
  discoveredModelsByAgent?: Partial<Record<TuiAgent, CommitMessageAiModelCapability[]>>
  discoveredModelsByAgentByHost?: Partial<
    Record<string, Partial<Record<TuiAgent, CommitMessageAiModelCapability[]>>>
  >
  discoveredAtByAgentByHost?: Partial<Record<string, Partial<Record<TuiAgent, number>>>>
}

export type HostChatNamingUpdate = {
  recipe?: HostChatNamingRecipe
  modelChoice?: SourceControlAiModelChoice | null
  customAgentCommand?: string
  discoveredModelsByAgent?: Partial<Record<TuiAgent, CommitMessageAiModelCapability[]>>
  discoveredModelsByAgentByHost?: Partial<
    Record<string, Partial<Record<TuiAgent, CommitMessageAiModelCapability[]>>>
  >
  discoveredAtByAgentByHost?: Partial<Record<string, Partial<Record<TuiAgent, number>>>>
}
