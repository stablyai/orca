import { z } from 'zod'
import { AUTOMATION_RUN_FAILURE_COPY } from '../../automations/history/automation-run-failure-copy'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const MAX = 1_000_000
const count = lazyZodSchema(() => z.number().int().nonnegative().max(MAX))
const utcDay = lazyZodSchema(() => z.string().regex(/^\d{4}-\d{2}-\d{2}$/))
const shapeOf = <K extends string>(keys: readonly K[]) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: entries come directly from keys.
  Object.fromEntries(keys.map((k) => [k, count])) as Record<K, typeof count>

// oxfmt-ignore
const ORCH_KEYS = ['mail_eligible', 'mail_unread', 'mail_chat_held', 'mail_enter_pending', 'mail_offered_unread', 'mail_never_offered', 'mail_closed', 'questions_eligible', 'questions_taken', 'questions_unread_without_taker', 'workers_succeeded', 'workers_failed', 'workers_stopped', 'workers_abandoned', 'workers_failed_circuit_broken', 'workers_failed_settled_report', 'workers_failed_worktree_creating', 'workers_failed_worktree_created', 'workers_failed_setup_start', 'workers_failed_setup_wait', 'workers_failed_terminal_create', 'workers_failed_terminal_creating', 'workers_failed_terminal_readying', 'workers_failed_agent_readiness', 'workers_failed_dispatch_input', 'workers_failed_turn_observation'] as const
export const orchestrationOutcomesDailySchema = lazyZodSchema(() =>
  z
    .object({
      usage_day: utcDay,
      sample_rate: z.literal(0.1),
      ...shapeOf(ORCH_KEYS),
      win32_claude_terminal_workers: count.optional(),
      win32_claude_terminal_brief_fetched: count.optional(),
      win32_claude_terminal_readiness_or_input_failed: count.optional()
    })
    .strict()
)
export type OrchestrationOutcomesDailyProps = z.infer<typeof orchestrationOutcomesDailySchema>

// oxfmt-ignore
const AUTO_KEYS = ['chat_completed', 'chat_failed', 'chat_cancelled', 'chat_open', 'terminal_completed', 'terminal_failed', 'terminal_cancelled', 'terminal_open', 'prelaunch_completed', 'prelaunch_failed', 'prelaunch_cancelled', 'prelaunch_open', 'skipped_precheck', 'skipped_missed', 'skipped_unavailable', 'skipped_needs_interactive_auth', 'failed_missing_code', 'failed_unrecognized_code'] as const
export type AutomationFailureCodeField =
  `failed_code_${Exclude<keyof typeof AUTOMATION_RUN_FAILURE_COPY, 'runCancelled'>}`
const failureCodeShape = () => {
  const opt = z.number().int().nonnegative().max(MAX).optional()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: keys come from AUTOMATION_RUN_FAILURE_COPY.
  return Object.fromEntries(
    Object.keys(AUTOMATION_RUN_FAILURE_COPY)
      .filter((k) => k !== 'runCancelled')
      .map((k) => [`failed_code_${k}`, opt])
  ) as Record<AutomationFailureCodeField, z.ZodOptional<z.ZodNumber>>
}
export const automationRunsDailySchema = lazyZodSchema(() =>
  // oxfmt-ignore
  z.object({ usage_day: utcDay, sample_rate: z.literal(0.1), ...shapeOf(AUTO_KEYS), ...failureCodeShape() }).strict()
)
export type AutomationRunsDailyProps = z.infer<typeof automationRunsDailySchema>

// oxfmt-ignore
const wslAgentOutcome = lazyZodSchema(() => z.enum(['installed', 'partial', 'not_installed', 'parse', 'read', 'write', 'race', 'version', 'error_without_code', 'no_status']))
export type WslHookAgentOutcome = z.infer<typeof wslAgentOutcome>
export const wslHookInstallSchema = lazyZodSchema(() =>
  z
    .object({
      result: z.enum(['installed', 'partial', 'failed']),
      // oxfmt-ignore
      reason: z.enum(['bundle_missing', 'no_node', 'relay_start', 'connection_lost', 'detection_failed', 'installer_threw', 'agent_failed']).optional(),
      installed_count: count,
      failed_count: count,
      claude: wslAgentOutcome.optional(),
      antigravity: wslAgentOutcome.optional(),
      codex: wslAgentOutcome.optional()
    })
    .strict()
)
export type WslHookInstallProps = z.infer<typeof wslHookInstallSchema>

export const orchestrationOutcomeEventSchemas = {
  orchestration_outcomes_daily: orchestrationOutcomesDailySchema,
  automation_runs_daily: automationRunsDailySchema,
  wsl_hook_install: wslHookInstallSchema
} as const
