import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const bunAotRuntimeLifecycleSchema = lazyZodSchema(() =>
  z
    .object({
      action: z.enum([
        'toggle_enabled',
        'toggle_disabled',
        'download_started',
        'download_stalled',
        'download_cancelled',
        'download_failed',
        'download_succeeded',
        'removed',
        'boot_active',
        'boot_fallback',
        'auto_disabled'
      ]),
      platform: z.enum(['darwin', 'linux', 'win32']),
      arch: z.enum(['arm64', 'x64']),
      enrollment: z.enum(['opt_in', 'rollout', 'bundled']).optional(),
      duration_ms: z.number().int().nonnegative().optional(),
      bytes: z.number().int().nonnegative().optional(),
      error_code: z.string().max(120).optional()
    })
    .strict()
)

export const bunAotRuntimeHealthSchema = lazyZodSchema(() =>
  z
    .object({
      runtime_mode: z.enum(['bun_aot', 'electron_node']),
      child_role: z.enum(['daemon', 'jit_daemon', 'backend', 'scanner', 'sidecar']),
      enrollment: z.enum(['opt_in', 'rollout', 'bundled']).optional(),
      ready_ms: z.number().int().nonnegative().optional(),
      failure_ms: z.number().int().nonnegative().optional(),
      rss_mb: z.number().int().nonnegative().optional(),
      fallback_reason: z.string().max(120).optional(),
      exit_code: z.number().int().optional()
    })
    .strict()
)
