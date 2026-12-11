import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** `botSidebarView` in ui.set: the Bots section's sort and filters. */
export const BotSidebarViewParam = lazyZodSchema(() =>
  z.object({
    sortBy: z.enum(['manual', 'smart', 'recent', 'name']),
    hidePausedBots: z.boolean(),
    // Optional: a client from before it sends none.
    hideSleepingBots: z.boolean().optional(),
    hideSharedBots: z.boolean().optional(),
    hideSleepingWorkers: z.boolean()
  })
)

/** `botItemActivityMarks` in ui.set: Activity's per-item marks, in each bot's event-id space. */
export const BotItemActivityMarksParam = lazyZodSchema(() =>
  z.record(
    z.string(),
    z
      .object({
        seen: z.number().optional(),
        cleared: z.number().optional(),
        unread: z.number().optional()
      })
      .strict()
  )
)

/** `botSidebarFolders` in ui.set: the Bots section's folders; hydration normalizes what it holds. */
export const BotSidebarFoldersParam = lazyZodSchema(() =>
  z.object({
    folders: z.array(z.object({ id: z.string(), name: z.string() })),
    placements: z.record(z.string(), z.string()),
    topOrder: z.array(z.string()),
    sticky: z.literal(true).optional()
  })
)
