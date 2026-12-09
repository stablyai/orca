import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

// Counts only: a path, account or thread id would identify a machine.
const fileCount = lazyZodSchema(() => z.number().int().nonnegative().max(10_000_000))

/** What cleaning up the move's leftover Codex history copies did; once per install and version. */
export const codexHistoryCopiesCleanupSchema = lazyZodSchema(() =>
  z
    .object({
      platform: z.enum(['darwin', 'win32']),
      homes: z.number().int().nonnegative().max(1000),
      // Deleted once ~/.codex was shown to hold every byte.
      files_deleted: fileCount,
      mb_reclaimed: fileCount,
      // Linked back from the trash: a check after the rename failed.
      files_restored: fileCount,
      // Holds bytes ~/.codex lacks.
      kept_differs: fileCount,
      // A process has it open, could have without the check seeing it, or that couldn't be told.
      kept_open: fileCount,
      // Another name shares its bytes.
      kept_linked: fileCount,
      kept_missing_original: fileCount,
      // Written to, or swapped, between the walk and the delete.
      kept_changed: fileCount,
      kept_error: fileCount,
      // The original or the copy is compressed and the other isn't: never decoded to compare.
      kept_compressed: fileCount,
      // A Codex holds the thread's writer lock, or the locks couldn't be held.
      kept_busy: fileCount,
      // Past this launch's read budget; checked on a later launch.
      deferred: fileCount,
      // Homes on a network volume (or one that can't be told): kept whole.
      stuck_network_volume: z.number().int().nonnegative().max(1000),
      // Homes on a volume with coarse timestamps (HFS+, FAT, exFAT), or copies whose original is
      // behind a link or on another volume: kept.
      stuck_volume_type: z.number().int().nonnegative().max(1000),
      // The longest Codex's lock coordination was held for one batch's renames.
      max_lock_hold_ms: z.number().int().nonnegative().max(60_000)
    })
    .strict()
)
