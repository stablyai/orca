import { z } from 'zod'
import { ANIMATION_OFFLOAD_STATES } from '../../app-lifecycle/animation-offload-contract'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const animationOffloadStateSchema = lazyZodSchema(() => z.enum(ANIMATION_OFFLOAD_STATES))

export const GPU_PROCESS_CRASH_REASONS = [
  'abnormal-exit',
  'killed',
  'crashed',
  'oom',
  'launch-failed',
  'integrity-failure',
  'memory-eviction'
] as const

// Percent of one core, as in Activity Monitor; a busy machine can exceed 100.
const cpuPercentSchema = lazyZodSchema(() => z.number().nonnegative().max(100_000))

export const animationOffloadEventSchemas = {
  /** Average CPU of Orca's own processes, to compare launches with and without animation offload. */
  app_cpu_usage: lazyZodSchema(() =>
    z
      .object({
        animation_offload: animationOffloadStateSchema,
        // `toggled` closes the window early, which gives each new user a row from before the change.
        trigger: z.enum(['half_hour', 'toggled']),
        // `opt_in` rows come from users of the setting; only `health` rows represent everyone.
        sample_group: z.enum(['health', 'opt_in']),
        window_minutes: z.number().int().positive(),
        main_cpu_pct: cpuPercentSchema,
        renderer_cpu_pct: cpuPercentSchema,
        gpu_cpu_pct: cpuPercentSchema
      })
      .strict()
  ),
  /** First unexpected GPU process exit of a launch. */
  gpu_process_crashed: lazyZodSchema(() =>
    z
      .object({
        animation_offload: animationOffloadStateSchema,
        reason: z.enum(GPU_PROCESS_CRASH_REASONS)
      })
      .strict()
  )
} as const
