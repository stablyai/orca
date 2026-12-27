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
    batchCadence: z.enum(['interval']).optional().catch(undefined)
  })
)

export type FileWatchBatchCadence = NonNullable<z.infer<typeof FileWatch>['batchCadence']>

/** Set by a save, a user act: its first read may start a stopped WSL distro. Older hosts strip it. */
export const ReadForSave = lazyZodSchema(() =>
  z.object({
    forSave: z
      .unknown()
      .transform((v) => v === true)
      .optional()
  })
)

export const FileOpen = lazyZodSchema(() =>
  WorktreeSelector.extend({
    relativePath: z
      .unknown()
      .transform((v) => (typeof v === 'string' ? v : ''))
      .pipe(z.string().min(1, 'Missing relative path'))
  })
)

export const FileRead = lazyZodSchema(() => FileOpen.extend(ReadForSave.shape))
