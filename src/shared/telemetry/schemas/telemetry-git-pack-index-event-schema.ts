import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/**
 * A clone with many unindexed packs while Git's own maintenance runs: would refreshing the index
 * help, and does it work. Buckets and fixed enums only: never a path or repo name.
 */
export const gitPackIndexHeldLockSchema = lazyZodSchema(() =>
  z
    .object({
      enabled: z.boolean(),
      outcome: z.enum(['written', 'would_write', 'blocked', 'failed', 'rolled_back']),
      blocked_by: z
        .enum([
          'platform',
          'pack_bitmap',
          'gc_running',
          'git_version',
          'git_config',
          'older_packs',
          'index_busy',
          'store_changed'
        ])
        .optional(),
      unindexed_packs_bucket: z.enum(['512_2047', '2048_8191', 'gte_8192']),
      lock_age_bucket: z.enum(['10m_1h', '1h_6h', '6h_24h', 'gte_24h']),
      elapsed_ms_bucket: z.enum(['lt_10s', '10s_1m', 'gte_1m']).optional()
    })
    .strict()
)
