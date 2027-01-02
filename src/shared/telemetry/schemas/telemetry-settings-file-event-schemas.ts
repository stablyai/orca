import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Once per launch: whether settings.json could be used. Never a path, key or setting. */
export const settingsFileStatusSchema = lazyZodSchema(() =>
  z
    .object({
      state: z.enum(['ok', 'missing', 'unreadable']),
      mistake: z.boolean(),
      write_failed: z.boolean(),
      changes_waiting: z.boolean(),
      has_invalid_keys: z.boolean(),
      has_ignored_keys: z.boolean()
    })
    .strict()
)
