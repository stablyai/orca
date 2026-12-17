import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { PLUGIN_HOST_ID_MAX_LENGTH } from './plugin-host-api-workspace-methods'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

/** Host API 1.11: open a bot's Home/chat, local or on a connected server. */

const botOpenParams = lazyZodSchema(() =>
  z.strictObject({
    /** The bot's id, as its host lists it. */
    botId: z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH),
    /** The host that runs the bot: `local`, `ssh:…` or `runtime:…`. Omitted searches every bot host
     *  Orca lists, and two hosts with the id are refused as ambiguous. */
    hostId: z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH).optional()
  })
)
const botOpenResult = lazyZodSchema(() => z.object({ opened: z.literal(true) }))

export const PLUGIN_BOT_ACTIONS_API = {
  'bot.open': spec({
    summary:
      "Shows a bot's Home/chat in Orca, as clicking it in the sidebar does, local or on a connected server; a bot is named by its id and, when two hosts have it, its `hostId`.",
    since: 11,
    scope: 'any-workspace',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: botOpenParams,
    result: botOpenResult
  })
}
