import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'
import { pluginWorkspaceIdSchema } from './plugin-host-api-workspace-methods'

export const PLUGIN_OPEN_SESSION_API = {
  'agent.focusOpenSession': spec({
    summary:
      'Focuses an existing Orca chat or agent terminal tab; never starts or resumes a session.',
    since: 10,
    proposed: true,
    scope: 'any-workspace',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: lazyZodSchema(() =>
      z.strictObject({
        workspaceId: pluginWorkspaceIdSchema,
        orcaSessionId: z.string().uuid()
      })
    ),
    result: lazyZodSchema(() => z.object({ focused: z.literal(true) }))
  })
}
