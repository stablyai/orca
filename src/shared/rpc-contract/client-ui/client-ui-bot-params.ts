import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** `botSidebarView` in ui.set: the Bots section's sort, display and filters. */
export const BotSidebarViewParam = lazyZodSchema(() =>
  z.object({
    sortBy: z.enum(['manual', 'smart', 'recent', 'name']),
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

/** `botPageLayout` in ui.set: bot-page chat pane visibility and remembered split width. */
export const BotPageLayoutParam = lazyZodSchema(() =>
  z.object({
    hiddenChatWorkspaceKeys: z.array(z.string()),
    panelWidth: z.number().finite().nullable()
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
