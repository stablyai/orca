import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { PLUGIN_HOST_ID_MAX_LENGTH } from './plugin-host-api-workspace-methods'
import { ALL_SURFACES, spec } from './plugin-host-method-spec'

/** Host API 1.11: show an agent's chat or terminal in Orca's window, by its Orca session ID. */

const agentOpenParams = lazyZodSchema(() =>
  z.strictObject({
    /** The agent's Orca session ID, as `orca agent list` gives it; the `orca_session_id:` prefix is optional. */
    orcaSessionId: z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH)
  })
)
const agentOpenResult = lazyZodSchema(() =>
  z.object({
    /** The agent's Orca session ID, without the `orca_session_id:` prefix. */
    orcaSessionId: z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH),
    kind: z.enum(['chat', 'terminal']),
    /** Orca's window was asked to show it. False when a terminal agent's pane did not come forward:
     *  a newer focus request won, or the window could not show it. */
    focused: z.boolean()
  })
)

export const PLUGIN_AGENT_OPEN_API = {
  'agent.open': spec({
    summary:
      "Shows an agent in Orca's window, by its Orca session ID, as `orca agent open --focus` does: a chat gets its tab back and selected, a terminal agent's pane comes forward. Desktop app only. Orca can bring forward the local window that owns the agent's tab. Panels and editors need a click or key press in the frame. Opening never starts, wakes or messages an agent and leaves a pending question or approval as it is. A chat on another host, a terminal agent with no open terminal and an unknown ID are refused with `action_failed`.",
    since: 11,
    scope: 'any-workspace',
    capability: 'workspace:write',
    userActivation: true,
    mutation: true,
    surfaces: ALL_SURFACES,
    params: agentOpenParams,
    result: agentOpenResult
  })
}
