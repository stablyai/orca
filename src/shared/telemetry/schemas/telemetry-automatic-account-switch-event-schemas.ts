import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { NATIVE_CHAT_AGENTS } from '../../agent-launch/permissions/agent-chat-permission-support'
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
export const AUTOMATIC_ACCOUNT_SWITCH_COOLDOWN_ROOMS = [
  'later_cycle',
  'unnamed_mark',
  'other'
] as const
export type AutomaticAccountSwitchCooldownRoom =
  (typeof AUTOMATIC_ACCOUNT_SWITCH_COOLDOWN_ROOMS)[number]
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
      cooldown_room: z.enum(AUTOMATIC_ACCOUNT_SWITCH_COOLDOWN_ROOMS).optional(),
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
      (p) => !p.cooldown_room || (p.outcome === 'skipped' && p.skip_reason === 'all-cooling-down'),
      { message: 'cooldown_room is only valid for all-cooling-down skips', path: ['cooldown_room'] }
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
      repeat_account: z.literal(true).optional(),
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

// Closed enums only; never include names, ids, paths or text.
// Emits once per (chat, limit), plus one "sent" (>10m) if a held chat sends later (each sampled separately).
// Distinct chats = sent (<10m) + held + ended; exclude sent (>10m) as overlap.
export const NATIVE_CHAT_RESET_CONTINUE_HELD_REASONS = [
  'reading_unknown_reset',
  'reading_spent',
  'reading_stale',
  'switch_pending',
  'binding',
  'queue_or_busy',
  'chain_limit',
  'send_refused',
  'not_eligible'
] as const
export const NATIVE_CHAT_RESET_CONTINUE_BUCKETS = ['<1m', '1-3m', '3-10m', '>10m'] as const
export type ResetContinueHeldReason = (typeof NATIVE_CHAT_RESET_CONTINUE_HELD_REASONS)[number]
export type ResetContinueBucket = (typeof NATIVE_CHAT_RESET_CONTINUE_BUCKETS)[number]

export const nativeChatResetContinueSchema = lazyZodSchema(() =>
  z
    .object({
      provider: z.enum([...NATIVE_CHAT_AGENTS, 'other']),
      bot: z.boolean(),
      result: z.enum(['sent', 'held', 'ended']),
      reason: z.enum(NATIVE_CHAT_RESET_CONTINUE_HELD_REASONS).optional(),
      bucket: z.enum(NATIVE_CHAT_RESET_CONTINUE_BUCKETS).optional()
    })
    .strict()
    .refine(
      ({ result: r, reason, bucket }) =>
        (r === 'sent' ? Boolean(bucket) : !bucket) && (r === 'held' ? Boolean(reason) : !reason),
      { message: 'reason and bucket must match result' }
    )
)

const RES = ['ok', 'closed_early', 'cancelled', 'replaced', 'timeout', 'refused', 'error'] as const

export const accountSignInResultSchema = lazyZodSchema(() =>
  z
    .object({
      provider: automaticAccountSwitchProviderSchema,
      kind: z.enum(['add', 'sign_in_again']),
      way: z.enum(['browser', 'copy_link', 'device', 'pasted_code']),
      result: z.enum(RES),
      runtime: z.enum(['local', 'wsl'])
    })
    .strict()
)
export type AccountSignInResultProps = z.infer<typeof accountSignInResultSchema>

const sessionCount = () => z.number().int().min(0)
/** The question about moving sessions after an account pick. `asked`: the host handed a window
 *  one question, a replaced one again; it cannot know that the window drew it. `list_failed`:
 *  `unread` sessions were left out, 0 when no list could be made. The counts of `finished` other
 *  than `offered` add up to it. */
export const accountSessionMoveSchema = lazyZodSchema(() => {
  const provider = z.enum(['claude', 'codex'])
  return z.discriminatedUnion('stage', [
    z.strictObject({ provider, stage: z.literal('list_failed'), unread: sessionCount() }),
    z.strictObject({ provider, stage: z.enum(['asked', 'accepted']), offered: sessionCount() }),
    z.strictObject({
      provider,
      stage: z.literal('finished'),
      offered: sessionCount(),
      moved: sessionCount(),
      gone: sessionCount(),
      account_busy: sessionCount(),
      changed: sessionCount(),
      busy: sessionCount(),
      read_failed: sessionCount(),
      not_moved: sessionCount(),
      stopped: sessionCount(),
      unconfirmed: sessionCount()
    })
  ])
})
export type AccountSessionMoveProps = z.infer<typeof accountSessionMoveSchema>

export const automaticAccountSwitchEventSchemas = {
  account_session_move: accountSessionMoveSchema,
  existing_session_started: lazyZodSchema(() =>
    z.strictObject({
      provider: z.enum(['claude', 'codex']),
      surface: automaticAccountSwitchSurfaceSchema,
      last_pick: z.enum(['person', 'automatic', 'none']),
      wanted: z.enum(['own', 'current']),
      ran_on: z.enum(['own', 'current', 'other', 'system_default', 'unknown', 'not_started']),
      reason: z
        .enum([
          'removed',
          'signed_out',
          'cannot_check',
          'old_cli',
          'account_unreported',
          'unknown_owner'
        ])
        .optional(),
      first_turn: z.enum(['completed', 'limited', 'refused', 'failed', 'running', 'none'])
    })
  ),
  automatic_account_switch_attempt: lazyZodSchema(() =>
    z.union([
      automaticAccountSwitchAttemptSchema,
      z
        .object({
          provider: z.enum(['claude', 'codex']),
          surface: z.literal('chat'),
          idle_replaced: z.enum(['spent', 'healthy', 'unknown'])
        })
        .strict()
    ])
  ),
  automatic_account_switch_continued: automaticAccountSwitchContinuedSchema,
  automatic_account_switch_limit_reached: automaticAccountSwitchLimitReachedSchema,
  automatic_account_switching_setting_changed: automaticAccountSwitchingSettingChangedSchema,
  native_chat_reset_continue: nativeChatResetContinueSchema,
  native_chat_early_continue: lazyZodSchema(() =>
    z
      .object({
        provider: z.enum([...NATIVE_CHAT_AGENTS, 'other']),
        named: z.boolean(),
        result: z.enum(['sent', 'refused'])
      })
      .strict()
  ),
  account_sign_in_result: accountSignInResultSchema
} as const
