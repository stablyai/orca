import { z } from 'zod'
import {
  AUTOMATION_RUN_DAILY_FAILURE_CODES,
  type AutomationRunDailyFailureCode
} from '../../automations/history/automation-run-failure-copy'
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

const orchestrationOutcomesDailySchema = lazyZodSchema(() =>
  z.strictObject({
    usage_day: utcDay,
    sample_rate: z.literal(0.1),
    ...shapeOf(ORCHESTRATION_OUTCOMES_COUNT_KEYS),
    win32_claude_terminal_workers: count.optional(),
    win32_claude_terminal_brief_fetched: count.optional(),
    win32_claude_terminal_readiness_or_input_failed: count.optional()
  })
)
export type OrchestrationOutcomesDailyProps = z.infer<typeof orchestrationOutcomesDailySchema>

export type AutomationFailureCodeField = `failed_code_${AutomationRunDailyFailureCode}`
const failureCodeShape = () => {
  const opt = count.optional()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: keys come from AUTOMATION_RUN_DAILY_FAILURE_CODES.
  return Object.fromEntries(
    [...AUTOMATION_RUN_DAILY_FAILURE_CODES].map((k) => [`failed_code_${k}`, opt])
  ) as Record<AutomationFailureCodeField, z.ZodOptional<z.ZodNumber>>
}
const automationRunsDailySchema = lazyZodSchema(() =>
  z.strictObject({
    usage_day: utcDay,
    sample_rate: z.literal(0.1),
    ...shapeOf(AUTOMATION_RUNS_COUNT_KEYS),
    chat_failed_uncoded: count.optional(),
    terminal_failed_uncoded: count.optional(),
    ...failureCodeShape()
  })
)
export type AutomationRunsDailyProps = z.infer<typeof automationRunsDailySchema>

export const orchestrationOutcomeEventSchemas = {
  orchestration_outcomes_daily: orchestrationOutcomesDailySchema,
  automation_runs_daily: automationRunsDailySchema
} as const
