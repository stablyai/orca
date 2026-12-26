import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

// Buckets and fixed enums only: never a path or repo name.
const packCount = lazyZodSchema(() =>
  z.enum(['lt_128', '128_511', '512_2047', '2048_8191', 'gte_8192'])
)

/** Orca trying to combine a repo's many pack files; sent only once a repo has enough packs to need it. */
export const gitPackRepackSchema = lazyZodSchema(() =>
  z
    .object({
      outcome: z.enum([
        'repacked',
        'repacked_unindexed',
        'no_progress',
        'opted_out',
        'protected',
        'unsupported_git',
        'probe_timed_out',
        'deferred',
        'failed',
        // Orca stopped waiting but Git kept going; a `finished_late` event follows if the app stays open.
        'still_running'
      ]),
      blocked_by: z
        .enum([
          'shallow',
          'maintenance_lock',
          'gc_pid',
          'missing_object',
          'disk_full',
          'out_of_memory',
          'other'
        ])
        .optional(),
      lock_age_bucket: z.enum(['lt_10m', '10m_1h', '1h_6h', 'gte_6h']).optional(),
      finished_late: z.boolean().optional(),
      shallow: z.boolean().optional(),
      partial_clone: z.boolean().optional(),
      shallow_repack_enabled: z.boolean(),
      packs_before_bucket: packCount.optional(),
      packs_after_bucket: packCount.optional(),
      elapsed_ms_bucket: z.enum(['lt_10s', '10s_1m', '1m_10m', '10m_1h', 'gte_1h'])
    })
    .strict()
)
