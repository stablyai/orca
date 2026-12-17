import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  BOT_SIDEBAR_TAB_MAX_COUNT,
  BOT_SIDEBAR_TAB_MAX_MEMBERS,
  BOT_SIDEBAR_TAB_NAME_MAX_LENGTH
} from '../../bots/bot-sidebar-tabs'

export const BotSidebarTabsParam = lazyZodSchema(() =>
  z
    .object({
      activeTabId: z.string().min(1).nullable(),
      tabs: z
        .array(
          z
            .object({
              id: z.string().min(1),
              name: z.string().min(1).max(BOT_SIDEBAR_TAB_NAME_MAX_LENGTH),
              entryKeys: z.array(z.string().min(1)).max(BOT_SIDEBAR_TAB_MAX_MEMBERS)
            })
            .strict()
        )
        .max(BOT_SIDEBAR_TAB_MAX_COUNT)
    })
    .strict()
)
