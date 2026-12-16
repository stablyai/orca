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
    hidePoppedOutBots: z.boolean().optional(),
    hideSleepingWorkers: z.boolean(),
    showHiddenBots: z.boolean().optional()
  })
)

/** `botSidebarPlacements` in ui.set: bots hidden or nested under a main bot, by entry key. */
export const BotSidebarPlacementsParam = lazyZodSchema(() =>
  z.record(
    z.string(),
    z
      .object({
        hidden: z.literal(true).optional(),
        parent: z.string().min(1).optional(),
        helpersOpen: z.literal(true).optional()
      })
      .strict()
  )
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
