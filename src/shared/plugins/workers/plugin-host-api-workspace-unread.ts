import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { PLUGIN_HOST_ID_MAX_LENGTH } from './plugin-host-api-workspace-methods'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

/** Host API 1.11: mark a workspace unread or read in Orca's sidebar. */

const workspaceSetUnreadParams = lazyZodSchema(() =>
  z.strictObject({
    /** The workspace, as `workspace.list` gives its id. */
    workspaceId: z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH),
    /** True marks the workspace unread; false marks it read (for a Git worktree, also acknowledges its attention indicator). */
    unread: z.boolean()
  })
)
const workspaceSetUnreadResult = lazyZodSchema(() => z.object({ unread: z.boolean() }))

export const PLUGIN_WORKSPACE_UNREAD_API = {
  'workspace.setUnread': spec({
    summary:
      "Marks a workspace unread or read in Orca's sidebar, matching `orca worktree set --unread/--read`; for a Git worktree, clearing unread also acknowledges its attention indicator.",
    since: 11,
    scope: 'any-workspace',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: workspaceSetUnreadParams,
    result: workspaceSetUnreadResult
  })
}
