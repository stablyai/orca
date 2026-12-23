import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const WorktreeSelector = lazyZodSchema(() =>
  z.object({
    worktree: z
      .unknown()
      .transform((v) => (typeof v === 'string' ? v : ''))
      .pipe(z.string().min(1, 'Missing worktree selector'))
  })
)

// Why: optional so older hosts ignore it and older clients keep the legacy trailing batch window;
// unknown future values fall back to legacy instead of rejecting the subscription.
export const FileWatch = lazyZodSchema(() =>
  WorktreeSelector.extend({
    batchCadence: z.enum(['interval']).optional().catch(undefined),
    // The client times its Git refreshes with `watchSettleMs`, so it may get early messages.
    acceptsEarly: z.literal(true).optional().catch(undefined)
  })
)

export type FileWatchBatching = Pick<z.infer<typeof FileWatch>, 'batchCadence' | 'acceptsEarly'>

export const FileOpen = lazyZodSchema(() =>
  WorktreeSelector.extend({
    relativePath: z
      .unknown()
      .transform((v) => (typeof v === 'string' ? v : ''))
      .pipe(z.string().min(1, 'Missing relative path'))
  })
)
