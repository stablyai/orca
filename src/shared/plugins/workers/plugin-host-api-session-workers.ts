import { z } from 'zod'
import { isOrcaSessionId } from '../../agent-session/identity/orca-session-address'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { WORKER_ONLY, spec } from './plugin-host-method-spec'

export const PLUGIN_SESSION_WORKERS_API = {
  'agent.listSessionWorkers': spec({
    summary:
      'Lists verified native Chat workers started directly by a local conversation. Pass a bare Orca session ID, not an orca_session_id:<id> address. After /clear pass the root or current ID; an intermediate predecessor returns no workers. parentSessionId and childSessionId are current IDs; parentOrcaSessionId and childOrcaSessionId are stable roots. Only the newest 50 dispatches are inspected. truncated means another dispatch exists, not another verified worker. Assignments to existing chats, provider subagents and terminal panes are excluded.',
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
