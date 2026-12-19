import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { AGENT_SESSION_ID_MAX_LENGTH } from '../../agent-session/agent-session-wire'
import { isOrcaSessionId } from '../../agent-session/identity/orca-session-address'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

/** Native chats of any workspace, by the Orca session id `orca agent list` gives. `chat.focus` runs
 *  the runtime method `orca chat focus` runs. */

const chatFocusParams = lazyZodSchema(() =>
  z.strictObject({
    /** The chat's Orca session id (`orcaSessionId` in `orca agent list --json`), not the agent's
     *  own session id `agents.list` gives. */
    sessionId: z
      .string()
      .max(AGENT_SESSION_ID_MAX_LENGTH)
      .refine(isOrcaSessionId, 'not an Orca session id')
  })
)
const chatFocusResult = lazyZodSchema(() =>
  z.object({
    /** False when Orca's window did not move to the chat: its tab is not open, a newer focus
     *  request won, or the window could not show it. */
    focused: z.boolean()
  })
)

export const PLUGIN_CHAT_ACTIONS_API = {
  'chat.focus': spec({
    summary:
      "Shows any open native chat's workspace and brings its tab to the front, as clicking it does; desktop app only. `sessionId` is the chat's Orca session id (`orcaSessionId` in `orca agent list --json`), not the id `agents.list` returns. `focused` is false when the chat's tab is not open, a newer focus request won or the window did not move to it.",
    since: 11,
    scope: 'any-workspace',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: chatFocusParams,
    result: chatFocusResult
  })
}
