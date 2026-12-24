import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'
import {
  PLUGIN_HOST_ID_MAX_LENGTH,
  PLUGIN_WORKSPACE_LABEL_MAX_LENGTH,
  PLUGIN_WORKSPACE_LIST_LIMIT,
  pluginWorkspaceIdSchema
} from './plugin-host-api-workspace-methods'

// Provisional floor for Host API 1.11, pending the next release.
export const PLUGIN_HOST_API_1_11_SINCE = '1.4.322'

const project = lazyZodSchema(() =>
  z.strictObject({
    projectId: z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH),
    hostId: z.literal('local').optional()
  })
)

export const PLUGIN_EXTERNAL_WORKTREE_API = {
  'workspace.listExternalWorktrees': spec({
    summary:
      'Lists external checkouts of a local Git project, including hidden ones. Pass the id from `project.list` and hostId "local" if the id occurs on multiple hosts. Each row reports actual visibility, explicit import and whether it would stay visible without that import. Excludes the selected checkout and Orca-managed worktrees.',
    since: 11,
    scope: 'any-workspace',
    capability: 'workspace:read',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: project,
    result: lazyZodSchema(() =>
      z.object({
        worktrees: z
          .array(
            z.object({
              id: pluginWorkspaceIdSchema,
              path: z.string().max(PLUGIN_HOST_ID_MAX_LENGTH),
              name: z.string().max(PLUGIN_WORKSPACE_LABEL_MAX_LENGTH),
              branch: z.string().max(PLUGIN_WORKSPACE_LABEL_MAX_LENGTH).nullable(),
              visible: z.boolean(),
              imported: z.boolean(),
              visibleWithoutImport: z.boolean()
            })
          )
          .max(PLUGIN_WORKSPACE_LIST_LIMIT),
        truncated: z.boolean()
      })
    )
  }),
  'workspace.setExternalWorktreeImported': spec({
    summary:
      'Sets the explicit import for one id from `workspace.listExternalWorktrees` in response to a user action. Requires both workspace:read and workspace:write. Removing an import hides a previously forgotten checkout again. Other checkouts follow their source rules and may stay visible. Repeating the same request returns changed: false. Never creates, moves or deletes a checkout.',
    since: 11,
    scope: 'any-workspace',
    capability: 'workspace:write',
    paramCapabilities: { worktreeId: 'workspace:read' },
    mutation: true,
    surfaces: WORKER_ONLY,
    params: lazyZodSchema(() =>
      project.extend({
        worktreeId: pluginWorkspaceIdSchema,
        imported: z.boolean()
      })
    ),
    result: lazyZodSchema(() =>
      z.object({ changed: z.boolean(), imported: z.boolean(), visible: z.boolean() })
    )
  })
}
