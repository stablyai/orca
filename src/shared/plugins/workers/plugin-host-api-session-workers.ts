import { z } from 'zod'
import { isOrcaSessionId } from '../../agent-session/identity/orca-session-address'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { WORKER_ONLY, spec } from './plugin-host-method-spec'

export const PLUGIN_SESSION_WORKERS_API = {
  'agent.listSessionWorkers': spec({
    summary:
      'Lists the verified direct native Chat workers of one native conversation on this Orca host. Both endpoints have a current Orca session ID and a stable /clear root; omitted if unavailable. Never provider subagents or terminal panes.',
    since: 11,
    scope: 'any-workspace',
    capability: 'conversation:lineage',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: lazyZodSchema(() => z.strictObject({ sessionId: z.string().refine(isOrcaSessionId) })),
    result: lazyZodSchema(() =>
      z.object({
        workers: z
          .array(
            z.object({
              hostId: z.literal('local'),
              parentSessionId: z.string().min(1).max(128),
              parentOrcaSessionId: z.string().min(1).max(128),
              childSessionId: z.string().min(1).max(128),
              childOrcaSessionId: z.string().min(1).max(128)
            })
          )
          .max(50),
        truncated: z.boolean()
      })
    )
  })
}
