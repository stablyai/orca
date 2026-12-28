import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { BOT_PREVIEW_AVATAR_SIZES } from '../../bots/sidebar/bot-sidebar-view'

/** `botSidebarView` in ui.set: the Bots section's sort, display and filters. */
export const BotSidebarViewParam = lazyZodSchema(() =>
  z.object({
    sortBy: z.enum(['manual', 'smart', 'recent', 'name']),
    collapsedAvatarSize: z.enum(BOT_PREVIEW_AVATAR_SIZES).optional(),
    hidePausedBots: z.boolean(),
    // Optional: a client from before it sends none.
    hideSleepingBots: z.boolean().optional(),
    hideSharedBots: z.boolean().optional(),
    hidePoppedOutBots: z.boolean().optional(),
    workerDisplay: z
      .object({
        projectBadge: z.boolean(),
        projectName: z.boolean(),
        agentIcon: z.boolean(),
        timestamp: z.boolean(),
        status: z.boolean()
      })
      .optional(),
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
