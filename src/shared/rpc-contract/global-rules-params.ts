import { z } from 'zod'
import { GLOBAL_RULES_TARGET_IDS } from '../global-rules/global-rules-types'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const GLOBAL_RULES_MAX_BYTES = 512 * 1024

export const GlobalRulesTargetIdSchema = lazyZodSchema(() => z.enum(GLOBAL_RULES_TARGET_IDS))

export const GlobalRulesConflictResolutionSchema = lazyZodSchema(() =>
  z.enum(['refuse', 'backup-and-replace', 'import-and-replace'])
)

export const GlobalRulesReadParams = lazyZodSchema(() => z.object({}))

export const GlobalRulesSaveParams = lazyZodSchema(() =>
  z.object({
    content: z.string().max(GLOBAL_RULES_MAX_BYTES)
  })
)

export const GlobalRulesLinkParams = lazyZodSchema(() =>
  z.object({
    targetId: GlobalRulesTargetIdSchema,
    onConflict: GlobalRulesConflictResolutionSchema.optional()
  })
)

export const GlobalRulesUnlinkParams = lazyZodSchema(() =>
  z.object({
    targetId: GlobalRulesTargetIdSchema
  })
)
