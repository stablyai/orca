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
      'Lists external checkouts of a local Git project, including hidden ones. Pass the id from `project.list` and hostId "local" if the id occurs on multiple hosts. Excludes the selected checkout and Orca-managed worktrees. Each row reports effective visibility, explicit import and visibility without that import. The id names a checkout instance when known. Otherwise `idScope: "path"` targets the current checkout at that project path, including a replacement.',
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
              idScope: z.enum(['instance', 'path']),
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
      'Sets one explicit import on user action. Requires workspace:read and workspace:write. Use a current id from `workspace.listExternalWorktrees`. Refresh on conflict. Removing the import restores any previous hidden marker or follows source rules, so a checkout may stay visible. Repeating a request returns changed: false. Leaves discovery prompts and checkout files alone.',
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
