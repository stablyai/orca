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
        'boot_fallback'
      ]),
      platform: z.enum(['darwin', 'linux', 'win32']),
      arch: z.enum(['arm64', 'x64']),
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
      child_role: z.enum(['daemon', 'backend', 'scanner', 'sidecar']),
      ready_ms: z.number().int().nonnegative().optional(),
      rss_mb: z.number().int().nonnegative().optional(),
      fallback_reason: z.string().max(120).optional()
    })
    .strict()
)
