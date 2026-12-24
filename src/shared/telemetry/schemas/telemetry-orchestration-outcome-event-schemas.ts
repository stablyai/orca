import { z } from 'zod'
import { AUTOMATION_RUN_FAILURE_COPY } from '../../automations/history/automation-run-failure-copy'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  AUTOMATION_RUNS_COUNT_KEYS,
  DAILY_OUTCOME_MAX,
  ORCHESTRATION_OUTCOMES_COUNT_KEYS
} from '../orchestration-outcome-fields'

const count = lazyZodSchema(() => z.number().int().nonnegative().max(DAILY_OUTCOME_MAX))
const utcDay = lazyZodSchema(() => z.string().regex(/^\d{4}-\d{2}-\d{2}$/))
const shapeOf = <K extends string>(keys: readonly K[]) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: entries come directly from keys.
  Object.fromEntries(keys.map((k) => [k, count])) as Record<K, typeof count>

export const orchestrationOutcomesDailySchema = lazyZodSchema(() =>
  z
    .object({
      usage_day: utcDay,
      sample_rate: z.literal(0.1),
      ...shapeOf(ORCHESTRATION_OUTCOMES_COUNT_KEYS),
      win32_claude_terminal_workers: count.optional(),
      win32_claude_terminal_brief_fetched: count.optional(),
      win32_claude_terminal_readiness_or_input_failed: count.optional()
    })
    .strict()
)
export type OrchestrationOutcomesDailyProps = z.infer<typeof orchestrationOutcomesDailySchema>

export type AutomationFailureCodeField =
  `failed_code_${Exclude<keyof typeof AUTOMATION_RUN_FAILURE_COPY, 'runCancelled'>}`
const failureCodeShape = () => {
  const opt = z.number().int().nonnegative().max(DAILY_OUTCOME_MAX).optional()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: keys come from AUTOMATION_RUN_FAILURE_COPY.
  return Object.fromEntries(
    Object.keys(AUTOMATION_RUN_FAILURE_COPY)
      .filter((k) => k !== 'runCancelled')
      .map((k) => [`failed_code_${k}`, opt])
  ) as Record<AutomationFailureCodeField, z.ZodOptional<z.ZodNumber>>
}
export const automationRunsDailySchema = lazyZodSchema(() =>
  z
    .object({
      usage_day: utcDay,
      sample_rate: z.literal(0.1),
      ...shapeOf(AUTOMATION_RUNS_COUNT_KEYS),
      ...failureCodeShape()
    })
    .strict()
)
export type AutomationRunsDailyProps = z.infer<typeof automationRunsDailySchema>

const wslAgentOutcome = lazyZodSchema(() =>
  z.enum([
    'installed',
    'partial',
    'not_installed',
    'parse',
    'read',
    'write',
    'race',
    'version',
    'error_without_code',
    'no_status'
  ])
)
export type WslHookAgentOutcome = z.infer<typeof wslAgentOutcome>
export const wslHookInstallSchema = lazyZodSchema(() =>
  z
    .object({
      result: z.enum(['installed', 'partial', 'failed']),
      reason: z
        .enum([
          'bundle_missing',
          'no_node',
          'relay_start',
          'connection_lost',
          'detection_failed',
          'installer_threw',
          'agent_failed'
        ])
        .optional(),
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
