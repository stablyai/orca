import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { TASK_PROVIDERS } from '../../work-items/task-providers'

const MAX = 65_535
const n = (min = 0) => z.number().int().min(min).max(MAX)
const [obj, en] = [z.object, z.enum]
const SWITCH_ORIGINS = ['desktop', 'mobile', 'cli', 'paired', 'unattributed'] as const
export type BotAgentSwitchOrigin = (typeof SWITCH_ORIGINS)[number]
const SWITCH_REASONS = [
  ...(['bot_not_found', 'agent_unavailable', 'invalid_setup', 'catalog_timeout'] as const),
  ...(['catalog_unavailable', 'cli_missing', 'command_unrunnable', 'signed_out'] as const),
  ...(['concurrent_edit', 'save_failed', 'host_unavailable', 'launch_sync_failed'] as const),
  ...(['approvals', 'no_account', 'target_lookup_failed', 'provider_commit_failed'] as const),
  'home_sync_failed'
] as const
export type BotAgentSwitchFailureReason = (typeof SWITCH_REASONS)[number]
const POST_REASONS = [
  ...(['empty_title', 'empty_content', 'invalid_shape', 'unauthorized', 'forbidden'] as const),
  ...(['indistinguishable_options', 'indistinguishable_prompts', 'invalid_request'] as const),
  ...(['endpoint_missing', 'too_large', 'rate_limited', 'network', 'service_error'] as const),
  ...(['request_rejected', 'active_cycle_conflict', 'delivery_failed'] as const),
  ...(['reply_check_failed', 'drain_failed'] as const)
] as const
export type SlackQuestionCardPostFailureReason = (typeof POST_REASONS)[number]
const UNCONF = ['confirmation_timeout', 'confirmation_unauthorized'] as const
export type SlackQuestionCardUnconfirmedReason = (typeof UNCONF)[number]
const ANSWER_REASONS = [
  ...(['invalid_origin', 'signed_out', 'host_unavailable', 'bot_not_found', 'bot_paused'] as const),
  ...(['unauthorized_actor', 'item_not_found', 'origin_mismatch', 'origin_unlinked'] as const),
  ...(['stale_question', 'invalid_answer', 'answer_lookup_failed', 'answer_write_failed'] as const)
] as const
export type SlackQuestionCardAnswerFailureReason = (typeof ANSWER_REASONS)[number]
const CLEANUP_REASONS = [
  ...(['recheck_failed', 'checkout_unconfirmed', 'replacement_checkout'] as const),
  ...(['removal_failed', 'pass_failed'] as const)
] as const
export type BotWorkspaceCleanupFailureReason = (typeof CLEANUP_REASONS)[number]
const KEEP_REASONS = [
  ...(['bot_storage_unverified', 'bot_work_active', 'bot_workspace_shared'] as const),
  ...(['git_unknown', 'git_dirty', 'git_unpushed', 'active_session'] as const),
  ...(['too_recent', 'other'] as const)
] as const
export type BotWorkspaceCleanupKeepReason = (typeof KEEP_REASONS)[number]
type Sparse<R extends string> = Record<`${R}_count`, z.ZodOptional<z.ZodNumber>>
const sparse = <R extends string>(rs: readonly R[]) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: exact `${reason}_count` keys.
  Object.fromEntries(rs.map((r) => [`${r}_count`, n(1).optional()])) as Sparse<R>
const okSp = (v: Record<string, unknown>, r: unknown, k: number, rs: readonly string[]) => {
  const cs = rs.map((x) => v[`${x}_count`]).filter((c): c is number => typeof c === 'number')
  const s = cs.reduce((a, b) => a + b, 0)
  return r === 'multiple' ? cs.length >= 2 && (s === k || (k === MAX && s >= MAX)) : !cs.length
}
export const botAgentSwitchSchema = lazyZodSchema(() =>
  obj({
    surface: en(['settings', 'bot_set', 'composer']),
    origin: en(SWITCH_ORIGINS),
    result: en(['success', 'failed']),
    reason: en(SWITCH_REASONS).optional()
  })
    .strict()
    .refine((v) => (v.result === 'failed') === (v.reason !== undefined))
)
export const slackQuestionCardSchema = lazyZodSchema(() =>
  z.union([
    obj({
      operation: z.literal('post'),
      result: en(['posted', 'queued_unconfirmed', 'failed', 'partial']),
      posted_count: n(),
      failed_count: n(),
      reason: en([...POST_REASONS, ...UNCONF, 'multiple']).optional(),
      ...sparse(POST_REASONS)
    })
      .strict()
      .refine((v) => {
        const [p, f, r] = [v.posted_count, v.failed_count, v.reason]
        const u = r === UNCONF[0] || r === UNCONF[1]
        return (
          okSp(v, r, f, POST_REASONS) &&
          ((v.result === 'posted' && p > 0 && !f && !r) ||
            (v.result === 'queued_unconfirmed' && !p && !f && u) ||
            (v.result === 'failed' && !p && f > 0 && !!r && !u) ||
            (v.result === 'partial' && p > 0 && f > 0 && !!r && !u))
        )
      }),
    obj({
      operation: z.literal('answer'),
      result: en(['answered', 'failed']),
      reason: en(ANSWER_REASONS).optional()
    })
      .strict()
      .refine((v) => (v.result === 'answered') === (v.reason === undefined))
  ])
)
export const botWorkspaceCleanupRunSchema = lazyZodSchema(() => {
  const counts = { candidates: n(), removed: n(), archived: n(), kept: n(), failed: n() }
  return obj({
    trigger: en(['startup', 'hourly']),
    result: en(['success', 'held', 'partial', 'failed']),
    ...counts,
    reason: en([...CLEANUP_REASONS, 'multiple']).optional(),
    keep_reason: en([...KEEP_REASONS, 'multiple']).optional(),
    ...sparse(CLEANUP_REASONS)
  })
    .strict()
    .refine((v) => {
      const [sum, d] = [v.removed + v.archived + v.kept + v.failed, v.removed + v.archived]
      const fOk = !d && (v.failed > 0 ? !!v.reason : !v.candidates && v.reason === 'pass_failed')
      return (
        (sum === v.candidates || (v.candidates === MAX && sum >= MAX)) &&
        v.kept > 0 === (v.keep_reason !== undefined) &&
        okSp(v, v.reason, v.failed, CLEANUP_REASONS) &&
        ((v.result === 'success' && d > 0 && !v.failed && !v.reason) ||
          (v.result === 'held' && !d && !v.failed && v.kept > 0 && !v.reason) ||
          (v.result === 'partial' && d > 0 && v.failed > 0 && !!v.reason) ||
          (v.result === 'failed' && fOk))
      )
    })
})
/** One per press of Send in Send to bot…, from the renderer. */
export const botTaskSentSchema = lazyZodSchema(() =>
  obj({
    provider: en(TASK_PROVIDERS),
    surface: en(['list', 'board', 'detail', 'project']),
    result: en([
      'sent',
      'unconfirmed',
      'invalid_task',
      'start_failed',
      'send_failed',
      'open_failed',
      'bot_unavailable'
    ]),
    has_note: z.boolean()
  }).strict()
)
export const botOutcomeEventSchemas = {
  bot_agent_switch: botAgentSwitchSchema,
  slack_question_card: slackQuestionCardSchema,
  bot_workspace_cleanup_run: botWorkspaceCleanupRunSchema,
  bot_task_sent: botTaskSentSchema
} as const
