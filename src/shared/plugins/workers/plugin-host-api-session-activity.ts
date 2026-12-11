import { z } from 'zod'
import { isAgentSessionId } from '../../agent-session/identity/agent-session-id'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { ALL_SURFACES, spec } from './plugin-host-method-spec'

export const PLUGIN_HOST_API_1_11_SINCE = '1.4.301'

export const PLUGIN_SESSION_ACTIVITY_API = {
  'agent.readSessionActivity': spec({
    summary:
      'Reads the creation time of a local Native Chat by its Orca session id, in Unix milliseconds. If the session is unknown, unavailable, remote or in WSL, returns { createdAt: null }. This does not report message activity or unread state.',
    since: 11,
    scope: 'any-workspace',
    capability: 'agent:read',
    mutation: false,
    surfaces: ALL_SURFACES,
    params: lazyZodSchema(() =>
      z.strictObject({ orcaSessionId: z.string().refine(isAgentSessionId) })
    ),
    result: lazyZodSchema(() => z.object({ createdAt: z.number().int().nonnegative().nullable() }))
  })
}
