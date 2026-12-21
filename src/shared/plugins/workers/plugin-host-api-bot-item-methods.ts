import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  PLUGIN_HOST_ID_MAX_LENGTH,
  pluginWorkspaceIdSchema
} from './plugin-host-api-workspace-methods'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

/** Host API 1.11: open a tracked bot item (`#n` or uid) directly in its bot's Items panel. */

const botItemOpenParams = lazyZodSchema(() =>
  z
    .strictObject({
      /** The bot's Home workspace id from `workspace.list` (`folder:...`). Required when `botId` is omitted. */
      workspaceId: pluginWorkspaceIdSchema.optional(),
      /** The bot's id. Required when `workspaceId` is omitted. */
      botId: z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH).optional(),
      /** The host that owns the bot (`local`, `runtime:...`); needed only when two hosts have a bot with the same id. */
      hostId: z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH).optional(),
      /** The tracked item's number (`#n`, positive integer). Pass either `itemNumber` or `itemUid`. */
      itemNumber: z.number().int().positive().optional(),
      /** The tracked item's stable uid. Pass either `itemNumber` or `itemUid`. */
      itemUid: z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH).optional(),
      /** Also scroll the left sidebar to the bot and highlight its row. */
      revealInSidebar: z.boolean().optional()
    })
    .refine(
      (params) => params.workspaceId !== undefined || params.botId !== undefined,
      'either workspaceId or botId is required'
    )
    .refine(
      (params) => (params.itemNumber !== undefined) !== (params.itemUid !== undefined),
      'pass either itemNumber or itemUid, not both'
    )
)
const botItemOpenResult = lazyZodSchema(() => z.object({ opened: z.literal(true) }))

export const PLUGIN_BOT_ITEM_ACTIONS_API = {
  'botItem.open': spec({
    summary:
      "Opens a bot's Home and jumps straight to one of its tracked items (by `itemNumber` or `itemUid`) in the Items panel; desktop app only.",
    since: 11,
    scope: 'any-workspace',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: botItemOpenParams,
    result: botItemOpenResult
  })
}
