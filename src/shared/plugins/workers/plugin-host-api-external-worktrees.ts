import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'
import {
  PLUGIN_HOST_ID_MAX_LENGTH,
  PLUGIN_WORKSPACE_LABEL_MAX_LENGTH,
  PLUGIN_WORKSPACE_LIST_LIMIT,
  pluginWorkspaceIdSchema
} from './plugin-host-api-workspace-methods'

const project = lazyZodSchema(() =>
  z.strictObject({
    projectId: z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH),
    hostId: z.literal('local').optional()
  })
)

export const PLUGIN_EXTERNAL_WORKTREE_API = {
  'workspace.listExternalWorktrees': spec({
    summary:
      'Lists external checkouts of a local Git project, including hidden ones, without cleaning up saved state. Pass the id from `project.list` and hostId "local" if the id occurs on multiple hosts. Excludes the selected checkout, Orca-managed worktrees and pending removals. Each row reports effective visibility, explicit import and visibility without that import. The id names a checkout instance when known. Otherwise `idScope: "path"` targets the current checkout at that project path, including a replacement.',
    since: 11,
    scope: 'any-workspace',
    capability: 'worktree:read',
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
      'Sets one explicit import on user action. Requires worktree:read and worktree:import. Use a current id from `workspace.listExternalWorktrees`. Returns conflict for stale ids or paths that share an import key. Repeating imported: true confirms the import against a pending sidebar rollback and returns changed: false. Removing an import restores a prior hidden marker or follows source rules, so the checkout may stay visible. Leaves discovery prompts and checkout files alone.',
    since: 11,
    scope: 'any-workspace',
    capability: 'worktree:import',
    paramCapabilities: { worktreeId: 'worktree:read' },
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
