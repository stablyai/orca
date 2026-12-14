import { z } from 'zod'
import { isPluginRepositoryPath } from '../installation/plugin-path-safety'
import { pluginWorkspaceIdSchema } from './plugin-host-api-workspace-methods'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const PLUGIN_WORKSPACE_TERMINAL_LIMIT = 50
export const PLUGIN_WORKSPACE_LABEL_MAX_LENGTH = 512
export const PLUGIN_TERMINAL_ID_MAX_LENGTH = 1024

export const pluginEditorPathSchema = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(4096)
    .refine(isPluginRepositoryPath, 'expected a workspace-relative file path')
)

export const pluginActiveEditorSchema = lazyZodSchema(() =>
  z.strictObject({
    path: pluginEditorPathSchema,
    languageId: z.string().min(1).max(128).optional(),
    dirty: z.boolean()
  })
)
export type PluginActiveEditor = z.infer<typeof pluginActiveEditorSchema>

/** What `workspace.readContext` answers and `workspace.changed` carries. */
export const pluginWorkspaceContextSchema = lazyZodSchema(() =>
  z
    .object({
      /** The id `workspace.list` gives this workspace, which every workspace method takes: its
       *  `identity:` or `folder:` id, or for a workspace with no identity its raw id, which embeds
       *  its path and so reaches workers only, never panels or editors. Absent before host API 1.7;
       *  a panel checks for the field, since its `api.minor` counts only the methods it is offered. */
      workspaceId: pluginWorkspaceIdSchema.optional(),
      /** The front file in this workspace, or null on other tabs. Absent before host API 1.11. */
      activeEditor: pluginActiveEditorSchema.nullable().optional(),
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
