import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { launchSourceSchema } from './telemetry-property-schemas'

// Closed enums and bucketed durations only: never include account emails, ids, display names,
// paths, thread/session ids, prompt text or error message text.

export const AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS = ['claude', 'codex', 'antigravity'] as const
export const automaticAccountSwitchProviderSchema = lazyZodSchema(() =>
  z.enum(AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS)
)
export type AutomaticAccountSwitchTelemetryProvider = z.infer<
  typeof automaticAccountSwitchProviderSchema
>

export const AUTOMATIC_ACCOUNT_SWITCH_SURFACES = ['chat', 'terminal'] as const
export const automaticAccountSwitchSurfaceSchema = lazyZodSchema(() =>
  z.enum(AUTOMATIC_ACCOUNT_SWITCH_SURFACES)
)
export type AutomaticAccountSwitchSurface = z.infer<typeof automaticAccountSwitchSurfaceSchema>

export const AUTOMATIC_ACCOUNT_SWITCH_OUTCOMES = [
  'moved',
  'skipped',
  'failed',
  'superseded'
] as const
export const automaticAccountSwitchOutcomeSchema = lazyZodSchema(() =>
  z.enum(AUTOMATIC_ACCOUNT_SWITCH_OUTCOMES)
)
export const AUTOMATIC_ACCOUNT_SWITCH_SKIP_REASONS = [
  'no-other-account',
  'all-cooling-down',
  'all-paused',
  'not-signed-in',
  'could-not-check',
  'history-cannot-move',
  'external_login',
  'source_unknown',
  'not_eligible'
] as const
const switchReasons = [
  ...AUTOMATIC_ACCOUNT_SWITCH_SKIP_REASONS,
  'person_or_newer_work',
  'timeout',
  'switch_failed',
  'continue_failed',
  'identity_late',
  'host_spent',
  'unnamed'
] as const
export type AutomaticAccountSwitchReason = (typeof switchReasons)[number]
export const automaticAccountSwitchSkipReasonSchema = lazyZodSchema(() =>
  z.enum(AUTOMATIC_ACCOUNT_SWITCH_SKIP_REASONS)
)
export const AUTOMATIC_ACCOUNT_SWITCH_FAILURE_CLASSES = [
  'threw',
  'select_failed',
  'history_move_failed'
] as const
export const automaticAccountSwitchFailureClassSchema = lazyZodSchema(() =>
  z.enum(AUTOMATIC_ACCOUNT_SWITCH_FAILURE_CLASSES)
)
export type AutomaticAccountSwitchFailureClass = z.infer<
  typeof automaticAccountSwitchFailureClassSchema
>

export const AUTOMATIC_ACCOUNT_SWITCH_RUNTIMES = ['local', 'remote'] as const
export const automaticAccountSwitchRuntimeSchema = lazyZodSchema(() =>
  z.enum(AUTOMATIC_ACCOUNT_SWITCH_RUNTIMES)
)
export type AutomaticAccountSwitchRuntime = z.infer<typeof automaticAccountSwitchRuntimeSchema>

export const AUTOMATIC_ACCOUNT_SWITCH_CONTINUED_RESULTS = [
  'turn_started',
  'turn_completed',
  'signed_out_onward',
  'limit_again',
  'failed_other',
  'not_continued'
] as const
export const automaticAccountSwitchContinuedResultSchema = lazyZodSchema(() =>
  z.enum(AUTOMATIC_ACCOUNT_SWITCH_CONTINUED_RESULTS)
)
export type AutomaticAccountSwitchContinuedResult = z.infer<
  typeof automaticAccountSwitchContinuedResultSchema
>

export const AUTOMATIC_ACCOUNT_SWITCH_RECOVER_MS_BUCKETS = [
  '<10s',
  '10-60s',
  '1-5m',
  '5-30m',
  '>30m'
] as const
export const automaticAccountSwitchRecoverMsBucketSchema = lazyZodSchema(() =>
  z.enum(AUTOMATIC_ACCOUNT_SWITCH_RECOVER_MS_BUCKETS)
)
export type AutomaticAccountSwitchRecoverMsBucket = z.infer<
  typeof automaticAccountSwitchRecoverMsBucketSchema
>

export const automaticAccountSwitchAttemptSchema = lazyZodSchema(() =>
  z
    .object({
      provider: automaticAccountSwitchProviderSchema,
      surface: automaticAccountSwitchSurfaceSchema,
      launch_source: launchSourceSchema.optional(),
      reason: z.enum(switchReasons).optional(),
      previous: z.enum([...switchReasons, 'moved']).optional(),
      outcome: automaticAccountSwitchOutcomeSchema,
      skip_reason: automaticAccountSwitchSkipReasonSchema.optional(),
      failure_class: automaticAccountSwitchFailureClassSchema.optional(),
      onward: z.boolean(),
      hop: z.number().int().min(0).max(5),
      runtime: automaticAccountSwitchRuntimeSchema
    })
    .strict()
    .refine(
      (payload) =>
        payload.outcome === 'skipped'
          ? payload.skip_reason !== undefined
          : payload.skip_reason === undefined,
      {
        message: 'skip_reason is required if and only if outcome is skipped',
        path: ['skip_reason']
      }
    )
    .refine(
      (payload) =>
        payload.outcome === 'failed'
          ? payload.failure_class !== undefined
          : payload.failure_class === undefined,
      {
        message: 'failure_class is required if and only if outcome is failed',
        path: ['failure_class']
      }
    )
)
export type AutomaticAccountSwitchAttemptProps = z.infer<typeof automaticAccountSwitchAttemptSchema>

export const automaticAccountSwitchContinuedSchema = lazyZodSchema(() =>
  z
    .object({
      provider: automaticAccountSwitchProviderSchema,
      surface: automaticAccountSwitchSurfaceSchema,
      hop: z.number().int().min(0).max(5),
      reason: z.enum(['person_or_newer_work', 'continue_failed']).optional(),
      result: automaticAccountSwitchContinuedResultSchema,
      recover_ms_bucket: automaticAccountSwitchRecoverMsBucketSchema.optional()
    })
    .strict()
    .refine(
      (payload) =>
        payload.result === 'turn_started' || payload.result === 'turn_completed'
          ? payload.recover_ms_bucket !== undefined
          : payload.recover_ms_bucket === undefined,
      {
        message:
          'recover_ms_bucket is required if and only if the continued turn started or completed',
        path: ['recover_ms_bucket']
      }
    )
)
export const automaticAccountSwitchLimitReachedSchema = lazyZodSchema(() =>
  z
    .object({
      provider: automaticAccountSwitchProviderSchema,
      surface: automaticAccountSwitchSurfaceSchema,
      runtime: automaticAccountSwitchRuntimeSchema,
      automatic_switching_enabled: z.boolean()
    })
    .strict()
)
export const AUTOMATIC_ACCOUNT_SWITCHING_SETTING_SOURCES = ['settings'] as const
export const automaticAccountSwitchingSettingSourceSchema = lazyZodSchema(() =>
  z.enum(AUTOMATIC_ACCOUNT_SWITCHING_SETTING_SOURCES)
)
export type AutomaticAccountSwitchingSettingSource = z.infer<
  typeof automaticAccountSwitchingSettingSourceSchema
>

export const automaticAccountSwitchingSettingChangedSchema = lazyZodSchema(() =>
  z
    .object({
      enabled: z.boolean(),
      source: automaticAccountSwitchingSettingSourceSchema
    })
    .strict()
)
