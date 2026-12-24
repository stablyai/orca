import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const MAX = 65_535
const pos = () => z.number().int().min(1).max(MAX)
const nonNeg = () => z.number().int().min(0).max(MAX)
const SWITCH_ORIGINS = ['desktop', 'mobile', 'cli', 'paired', 'unattributed'] as const
export type BotAgentSwitchOrigin = (typeof SWITCH_ORIGINS)[number]
const SWITCH_REASONS = [
  ...(['bot_not_found', 'agent_unavailable', 'invalid_setup', 'catalog_timeout'] as const),
  ...(['catalog_unavailable', 'cli_missing', 'command_unrunnable', 'signed_out'] as const),
  ...(['concurrent_edit', 'save_failed', 'host_unavailable', 'launch_sync_failed'] as const),
  ...(['approvals', 'no_account', 'target_lookup_failed'] as const),
  ...(['provider_commit_failed', 'home_sync_failed'] as const)
] as const
export type BotAgentSwitchFailureReason = (typeof SWITCH_REASONS)[number]
const POST_REASONS = [
  ...(['empty_title', 'empty_content', 'invalid_shape'] as const),
  ...(['indistinguishable_options', 'indistinguishable_prompts'] as const),
  ...(['forbidden', 'invalid_request', 'endpoint_missing', 'too_large'] as const),
  ...(['rate_limited', 'network', 'service_error', 'request_rejected'] as const),
  ...(['active_cycle_conflict', 'delivery_failed', 'reply_check_failed', 'drain_failed'] as const)
] as const
export type SlackQuestionCardPostFailureReason = (typeof POST_REASONS)[number]
const UNCONF = ['confirmation_timeout', 'confirmation_unauthorized'] as const
export type SlackQuestionCardUnconfirmedReason = (typeof UNCONF)[number]
const ANSWER_REASONS = [
  ...(['invalid_origin', 'signed_out', 'host_unavailable', 'bot_not_found'] as const),
  ...(['bot_paused', 'unauthorized_actor', 'item_not_found', 'origin_mismatch'] as const),
  ...(['origin_unlinked', 'stale_question', 'invalid_answer'] as const),
  ...(['answer_lookup_failed', 'answer_write_failed'] as const)
] as const
export type SlackQuestionCardAnswerFailureReason = (typeof ANSWER_REASONS)[number]
const CLEANUP_REASONS = [
  ...(['recheck_failed', 'checkout_unconfirmed', 'replacement_checkout'] as const),
  ...(['removal_failed', 'pass_failed'] as const)
] as const
export type BotWorkspaceCleanupFailureReason = (typeof CLEANUP_REASONS)[number]

type Sparse<R extends string> = Record<`${R}_count`, z.ZodOptional<z.ZodNumber>>
const sparse = <R extends string>(rs: readonly R[]) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: exact `${reason}_count` keys.
  Object.fromEntries(rs.map((r) => [`${r}_count`, pos().optional()])) as Sparse<R>
const okSparse = (
  v: Record<string, unknown>,
  r: string | undefined,
  n: number,
  rs: readonly string[]
) => {
  const cs = rs.map((k) => v[`${k}_count`]).filter((c): c is number => typeof c === 'number')
  const s = cs.reduce((a, b) => a + b, 0)
  return r === 'multiple' ? cs.length >= 2 && (s === n || (n === MAX && s >= MAX)) : !cs.length
}

export const botAgentSwitchSchema = lazyZodSchema(() =>
  z
    .object({
      surface: z.enum(['settings', 'bot_set', 'composer']),
      origin: z.enum(SWITCH_ORIGINS),
      result: z.enum(['success', 'failed']),
      reason: z.enum(SWITCH_REASONS).optional()
    })
    .strict()
    .refine((v) => (v.result === 'failed') === (v.reason !== undefined))
)

export const slackQuestionCardSchema = lazyZodSchema(() =>
  z.union([
    z
      .object({
        operation: z.literal('post'),
        result: z.enum(['posted', 'queued_unconfirmed', 'failed', 'partial']),
        posted_count: nonNeg(),
        failed_count: nonNeg(),
        reason: z.enum([...POST_REASONS, ...UNCONF, 'multiple']).optional(),
        ...sparse(POST_REASONS)
      })
      .strict()
      .refine((v) => {
        const [p, f, r] = [v.posted_count, v.failed_count, v.reason]
        const u = r === UNCONF[0] || r === UNCONF[1]
        return (
          ((v.result === 'posted' && p > 0 && !f && !r) ||
            (v.result === 'queued_unconfirmed' && !p && !f && u) ||
            (v.result === 'failed' && !p && f > 0 && !!r && !u) ||
            (v.result === 'partial' && p > 0 && f > 0 && !!r && !u)) &&
          okSparse(v, r, f, POST_REASONS)
        )
      }),
    z
      .object({
        operation: z.literal('answer'),
        result: z.enum(['answered', 'failed']),
        reason: z.enum(ANSWER_REASONS).optional()
      })
      .strict()
      .refine((v) => (v.result === 'answered') === (v.reason === undefined))
  ])
)

export const botWorkspaceCleanupRunSchema = lazyZodSchema(() =>
  z
    .object({
      trigger: z.enum(['startup', 'hourly']),
      result: z.enum(['success', 'held', 'partial', 'failed']),
      candidates: pos(),
      removed: nonNeg(),
      archived: nonNeg(),
      kept: nonNeg(),
      failed: nonNeg(),
      reason: z.enum([...CLEANUP_REASONS, 'multiple']).optional(),
      ...sparse(CLEANUP_REASONS)
    })
    .strict()
    .refine((v) => {
      const [sum, done] = [v.removed + v.archived + v.kept + v.failed, v.removed + v.archived]
      return (
        (sum === v.candidates || (v.candidates === MAX && sum >= MAX)) &&
        ((v.result === 'success' && done > 0 && !v.failed && !v.reason) ||
          (v.result === 'held' && !done && !v.failed && v.kept > 0 && !v.reason) ||
          (v.result === 'partial' && done > 0 && v.failed > 0 && !!v.reason) ||
          (v.result === 'failed' && !done && v.failed > 0 && !!v.reason)) &&
        okSparse(v, v.reason, v.failed, CLEANUP_REASONS)
      )
    })
)

export const botOutcomeEventSchemas = {
  bot_agent_switch: botAgentSwitchSchema,
  slack_question_card: slackQuestionCardSchema,
  bot_workspace_cleanup_run: botWorkspaceCleanupRunSchema
} as const
