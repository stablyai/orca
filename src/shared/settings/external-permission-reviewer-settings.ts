import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const EXTERNAL_PERMISSION_REVIEWER_SCOPES = ['missing-auto', 'auto-and-fallback'] as const
export type ExternalPermissionReviewerScope = (typeof EXTERNAL_PERMISSION_REVIEWER_SCOPES)[number]

export const EXTERNAL_PERMISSION_REVIEWER_AGENT_ID_MAX_CHARS = 64
export const EXTERNAL_PERMISSION_REVIEWER_MODEL_MAX_CHARS = 128
export const EXTERNAL_PERMISSION_REVIEWER_THINKING_MAX_CHARS = 32
export const EXTERNAL_PERMISSION_REVIEWER_POLICY_MAX_CHARS = 1_000

export const ExternalPermissionReviewerSettingsSchema = lazyZodSchema(() =>
  z.strictObject({
    enabled: z.boolean(),
    scope: z.enum(EXTERNAL_PERMISSION_REVIEWER_SCOPES),
    agentId: z.string().max(EXTERNAL_PERMISSION_REVIEWER_AGENT_ID_MAX_CHARS),
    model: z.string().max(EXTERNAL_PERMISSION_REVIEWER_MODEL_MAX_CHARS).optional(),
    thinkingLevel: z.string().max(EXTERNAL_PERMISSION_REVIEWER_THINKING_MAX_CHARS).optional(),
    policy: z.string().max(EXTERNAL_PERMISSION_REVIEWER_POLICY_MAX_CHARS).optional()
  })
)

export type ExternalPermissionReviewerSettings = z.output<
  typeof ExternalPermissionReviewerSettingsSchema
>

export const DEFAULT_EXTERNAL_PERMISSION_REVIEWER_SETTINGS: ExternalPermissionReviewerSettings = {
  enabled: false,
  scope: 'auto-and-fallback',
  agentId: ''
}

export function normalizeExternalPermissionReviewerSettings(
  raw: unknown
): ExternalPermissionReviewerSettings {
  const parsed = ExternalPermissionReviewerSettingsSchema.safeParse(raw)
  if (!parsed.success) {
    return DEFAULT_EXTERNAL_PERMISSION_REVIEWER_SETTINGS
  }
  const agentId = parsed.data.agentId.trim()
  const model = parsed.data.model?.trim()
  const thinkingLevel = parsed.data.thinkingLevel?.trim()
  const policy = parsed.data.policy?.trim()
  return {
    enabled: parsed.data.enabled && agentId.length > 0,
    scope: parsed.data.scope,
    agentId,
    ...(model ? { model } : {}),
    ...(thinkingLevel ? { thinkingLevel } : {}),
    ...(policy ? { policy } : {})
  }
}
