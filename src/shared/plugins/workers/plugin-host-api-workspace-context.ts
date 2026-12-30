import { z } from 'zod'
import { ALL_SURFACES, spec } from './plugin-host-method-spec'
import {
  PLUGIN_HOST_ID_MAX_LENGTH,
  pluginWorkspaceIdSchema
} from './plugin-host-api-workspace-methods'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const PLUGIN_WORKSPACE_TERMINAL_LIMIT = 50
export const PLUGIN_WORKSPACE_LABEL_MAX_LENGTH = 512
export const PLUGIN_TERMINAL_ID_MAX_LENGTH = 1024

/** What `workspace.readContext` answers and `workspace.changed` carries. */
export const pluginWorkspaceContextSchema = lazyZodSchema(() =>
  z
    .object({
      /** The id `workspace.list` gives this workspace, which every workspace method takes: its
       *  `identity:` or `folder:` id, or for a workspace with no identity its raw id, which embeds
       *  its path and so reaches workers only, never panels or editors. A WSL host's
       *  workspace carries its `identity:` id from host API 1.11, its raw id before. Absent before host API 1.7;
       *  a panel checks for the field, since its `api.minor` counts only the methods it is offered. */
      workspaceId: pluginWorkspaceIdSchema.optional(),
      branch: z.string().max(PLUGIN_WORKSPACE_LABEL_MAX_LENGTH),
      displayName: z.string().max(PLUGIN_WORKSPACE_LABEL_MAX_LENGTH),
      /** Terminals of the focused workspace, so callers can address a specific
       *  terminal id — the API has no "active terminal" write target. */
      terminals: z
        .array(
          z
            .object({
              id: z.string().min(1).max(PLUGIN_TERMINAL_ID_MAX_LENGTH),
              /** The pane's name, or its terminal title; absent when it has neither. */
              title: z.string().max(PLUGIN_WORKSPACE_LABEL_MAX_LENGTH).optional()
            })
            .strict()
        )
        .max(PLUGIN_WORKSPACE_TERMINAL_LIMIT)
    })
    .strict()
    .nullable()
)

/** Keep workspace.changed and frames on the strict, path-free context schema. */
const workerWorkspaceContextSchema = lazyZodSchema(() =>
  pluginWorkspaceContextSchema
    .unwrap()
    .extend({
      path: z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH).optional()
    })
    .nullable()
)

export const frameWorkspaceReadContext = spec({
  summary:
    'Id, branch, name and terminal ids of the focused workspace, or null when none is focused.',
  since: 0,
  scope: 'active-workspace',
  capability: 'workspace:read',
  mutation: false,
  surfaces: ALL_SURFACES,
  params: lazyZodSchema(() => z.strictObject({}).optional()),
  result: pluginWorkspaceContextSchema
})

export const workspaceReadContext = spec({
  ...frameWorkspaceReadContext,
  summary: `${frameWorkspaceReadContext.summary} Workers can pass \`includePath: true\` for the directory on the owning host. Never resolve a remote path locally. The \`path\` field is absent by default, in frames, in \`workspace.changed\` and for missing paths or paths over ${PLUGIN_HOST_ID_MAX_LENGTH} characters.`,
  params: lazyZodSchema(() => z.strictObject({ includePath: z.boolean().optional() }).optional()),
  paramsSince: { includePath: 12 },
  extendedSince: { path: 12 },
  result: workerWorkspaceContextSchema
})
