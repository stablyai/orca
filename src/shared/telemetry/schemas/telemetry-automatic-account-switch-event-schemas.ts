import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { NATIVE_CHAT_AGENTS } from '../../agent-launch/permissions/agent-chat-permission-support'
import type { UsageRateLimitFailureKind } from '../../agent-usage/rate-limits/rate-limit-types'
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
  'chain_limit',
  'external_login',
  'source_unknown',
  'not_eligible',
  'child_work_active'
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

const onwardCauses = ['signed-out', 'quota', 'prediction-denied', 'model-unavailable'] as const
export const AUTOMATIC_ACCOUNT_SWITCH_RUNTIMES = ['local', 'remote'] as const
export const automaticAccountSwitchRuntimeSchema = lazyZodSchema(() =>
  z.enum(AUTOMATIC_ACCOUNT_SWITCH_RUNTIMES)
)
export type AutomaticAccountSwitchRuntime = z.infer<typeof automaticAccountSwitchRuntimeSchema>

export const AUTOMATIC_ACCOUNT_SWITCH_CONTINUED_RESULTS = [
  'turn_started',
  'start_unconfirmed',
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

export const AUTOMATIC_ACCOUNT_SWITCH_CONTINUED_REASONS = [
  'person_or_newer_work',
  'continue_failed',
  'start_unconfirmed',
  'upstream_error',
  'request_refused',
  'auth_unconfirmed'
] as const
export type AutomaticAccountSwitchContinuedReason =
  | (typeof AUTOMATIC_ACCOUNT_SWITCH_CONTINUED_REASONS)[number]
  | TerminalHoldReason
  | 'foreground_retry_recovered'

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
      reread: z.enum(['helped', 'no_help', 'timeout']).optional(),
      cooldown_room: z.enum(AUTOMATIC_ACCOUNT_SWITCH_COOLDOWN_ROOMS).optional(),
      failure_class: automaticAccountSwitchFailureClassSchema.optional(),
      onward: z.boolean(),
      onward_cause: z.enum(onwardCauses).optional(),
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
    .refine((p) => !p.onward_cause || p.onward, {
      message: 'onward_cause is only valid when onward is true',
      path: ['onward_cause']
    })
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

const terminalHolds = {
  foreground: ['foreground_tmux', 'foreground_other', 'foreground_unknown'],
  pane: ['unsent_input', 'missing_session', 'team_lead', 'shared_session', 'not_local'],
  selection: ['superseded', 'target_unavailable'],
  restart: [
    'move_error',
    'restart_unavailable',
    'no_resume_command',
    'stop_failed',
    'create_failed'
  ],
  timeout: ['move_timeout', 'history_timeout', 'followup_timeout'],
  launch: [
    'launch_foreground_shell',
    'launch_foreground_unknown',
    'launch_dialog',
    'launch_unready',
    'launch_binding'
  ],
  delivery: [
    'new_input',
    'submit_withheld',
    'send_permission',
    'send_permission_title',
    'send_permission_hook',
    'send_permission_screen',
    'send_plugin_denied',
    'send_not_writable',
    'send_after_enter',
    'send_failed'
  ]
} as const
const terminalHoldReasons = Object.values(terminalHolds).flat()
export type TerminalHoldReason = (typeof terminalHoldReasons)[number]
export function isTerminalHoldReason(value?: string): value is TerminalHoldReason {
  return terminalHoldReasons.some((reason) => value === reason)
}
export type TerminalMoveOutcome =
  | { outcome: 'unmoved'; reason: TerminalHoldReason; reasonText?: string }
  | { outcome: 'moved'; continued: false; reason: TerminalHoldReason }
  | { outcome: 'moved'; continued: true; reason?: 'foreground_retry_recovered' }

export const automaticAccountSwitchContinuedSchema = lazyZodSchema(() =>
  z
    .object({
      provider: automaticAccountSwitchProviderSchema,
      surface: automaticAccountSwitchSurfaceSchema,
      hop: z.number().int().min(0).max(5),
      onward_cause: z.enum(onwardCauses).optional(),
      reason: z
        .enum([
          ...AUTOMATIC_ACCOUNT_SWITCH_CONTINUED_REASONS,
          'foreground_retry_recovered',
          ...terminalHoldReasons
        ])
        .optional(),
      result: automaticAccountSwitchContinuedResultSchema,
      commands_running: z.boolean().optional(),
      recover_ms_bucket: automaticAccountSwitchRecoverMsBucketSchema.optional()
    })
    .strict()
    .refine(({ surface, result, reason }) => {
      if (result === 'start_unconfirmed' || reason === 'start_unconfirmed') {
        return (
          surface === 'chat' && result === 'start_unconfirmed' && reason === 'start_unconfirmed'
        )
      }
      if (surface === 'chat') {
        return !reason || reason === 'person_or_newer_work' || reason === 'continue_failed'
      }
      if (result === 'not_continued') {
        return isTerminalHoldReason(reason)
      }
      return reason === 'foreground_retry_recovered'
        ? result === 'turn_started'
        : !isTerminalHoldReason(reason)
    })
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
const NO_RESET_REASONS = ['billing_failed', 'not_full', 'no_period'] as const
export const NATIVE_CHAT_RESET_CONTINUE_BUCKETS = ['<1m', '1-3m', '3-10m', '>10m'] as const
export type ResetContinueHeldReason = (typeof NATIVE_CHAT_RESET_CONTINUE_HELD_REASONS)[number]
export type ResetContinueNoResetReason = (typeof NO_RESET_REASONS)[number]
export type ResetContinueBucket = (typeof NATIVE_CHAT_RESET_CONTINUE_BUCKETS)[number]

const isNoReset = (reason: string | undefined) => NO_RESET_REASONS.some((k) => k === reason)

export const nativeChatResetContinueSchema = lazyZodSchema(() =>
  z
    .object({
      provider: z.enum([...NATIVE_CHAT_AGENTS, 'other']),
      bot: z.boolean().optional(),
      result: z.enum(['sent', 'held', 'ended', 'reset_found', 'no_reset']),
      reason: z.enum([...NATIVE_CHAT_RESET_CONTINUE_HELD_REASONS, ...NO_RESET_REASONS]).optional(),
      bucket: z.enum(NATIVE_CHAT_RESET_CONTINUE_BUCKETS).optional(),
      prompt_open: z.boolean().optional()
    })
    .strict()
    .refine(
      ({ result: r, bot, reason, bucket, prompt_open }) =>
        (r === 'sent' ? Boolean(bucket) : !bucket) &&
        (r === 'reset_found' || r === 'no_reset'
          ? bot === undefined &&
            prompt_open !== undefined &&
            (r === 'no_reset' ? isNoReset(reason) : !reason)
          : bot !== undefined &&
            prompt_open === undefined &&
            (r === 'held' ? Boolean(reason) && !isNoReset(reason) : !reason)),
      { message: 'reason, bucket, bot and prompt_open must match result' }
    )
)

const RES = ['ok', 'closed_early', 'cancelled', 'replaced', 'timeout', 'refused', 'error'] as const

export const CODEX_RESTART_RESULTS = [
  'moved',
  'moved_without_screen',
  'kept_old_account',
  'not_local',
  'viewer_cannot_follow',
  'no_resume_command',
  'restart_unavailable',
  'account_preparation_failed',
  'busy',
  'saved_layout_differs',
  'stop_failed',
  'create_failed',
  'other'
] as const

const codexRestartResultSchema = lazyZodSchema(() =>
  z.object({ result: z.enum(CODEX_RESTART_RESULTS) }).strict()
)

export const accountSignInResultSchema = lazyZodSchema(() =>
  z
    .object({
      provider: automaticAccountSwitchProviderSchema,
      kind: z.enum(['add', 'sign_in_again']),
      way: z.enum(['browser', 'copy_link', 'device', 'pasted_code']),
      result: z.enum(RES),
      reason: z
        .enum([
          'cli_missing',
          'cli_unrunnable',
          'unsupported_cli',
          'config_blocked',
          'policy_blocked',
          'wsl_setup',
          'callback_busy',
          'link_failed',
          'network',
          'process_exit',
          'taken_over',
          'identity_missing',
          'storage',
          'keychain_refused',
          'keychain_timeout',
          'plan_multiple',
          'plan_unrecognized',
          'no_plan',
          'subscription_required',
          'verification_required',
          'ineligible',
          'invalid_grant',
          'oauth_denied',
          'save_failed',
          'launch_failed',
          'unknown'
        ])
        .optional(),
      plan_single_answered: z.literal(true).optional(),
      runtime: z.enum(['local', 'wsl'])
    })
    .strict()
    .refine(
      ({ provider, result, reason, plan_single_answered }) =>
        (plan_single_answered === undefined || provider === 'antigravity') &&
        (reason === undefined ||
          result === 'error' ||
          (provider === 'antigravity' && result === 'refused'))
    )
)
export type AccountSignInResultProps = z.infer<typeof accountSignInResultSchema>

const ANTIGRAVITY_UNREADABLE_USAGE_OUTCOMES = [
  'ok',
  'missing-credentials',
  'stale-token',
  'refreshable-credentials-without-token',
  'delegated-refresh-required',
  'deferred-by-live-session',
  'keychain-unavailable',
  'keychain-permission-needed',
  'missing-scope',
  'no-subscription',
  'network',
  'server',
  'parse',
  'rate-limited',
  'cli-unavailable',
  'usage-unavailable',
  'usage-not-reported',
  'unknown'
] as const satisfies readonly ('ok' | UsageRateLimitFailureKind)[]

export const automaticAccountSwitchEventSchemas = {
  automation_limit_run_ended: lazyZodSchema(() =>
    z
      .object({
        provider: automaticAccountSwitchProviderSchema,
        run: z.enum(['chat', 'bot']),
        result: z.enum(['completed', 'failed', 'not_delivered', 'timed_out'])
      })
      .strict()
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
  claude_login_save_on_close: lazyZodSchema(() =>
    z.strictObject({
      outcome: z.enum(['saved', 'gave_up', 'exited', 'limit', 'unverified']),
      wait: z.enum(['<1s', '1-10s', '10-30s', '30s+']),
      moment: z.enum(['starting', 'renewing']),
      placement: z.enum(['direct', 'relayed'])
    })
  ),
  account_sign_in_result: accountSignInResultSchema,
  agy_login_way: lazyZodSchema(() =>
    z.strictObject({
      way: z.enum(['private', 'shared']),
      agy_version: z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,6}$/)
    })
  ),
  agy_account_result: lazyZodSchema(() =>
    z.strictObject({
      usage_day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      counts: z.partialRecord(
        z.enum([
          'selected',
          'default',
          'resumed',
          'fallback',
          'prepared',
          'failed',
          'unreadable_vault',
          'unreadable_version',
          'unrouted',
          'keychain',
          'locked',
          'offline',
          'old_cli',
          'identity_mismatch',
          'save',
          'renewal',
          'stale_choice',
          'missing_history',
          'repaired'
        ]),
        z.number().int().min(1).max(1000000)
      )
    })
  ),
  // Committed saved local starts, excluding account moves. Automatic means switching was enabled.
  codex_account_restore: lazyZodSchema(() =>
    z.object({ outcome: z.enum(['same', 'automatic', 'changed']) }).strict()
  ),
  codex_restart_result: codexRestartResultSchema,
  antigravity_unreadable_usage_result: lazyZodSchema(() =>
    z.strictObject({
      runtime: z.enum(['host', 'wsl']),
      outcome: z.enum(ANTIGRAVITY_UNREADABLE_USAGE_OUTCOMES)
    })
  )
} as const
