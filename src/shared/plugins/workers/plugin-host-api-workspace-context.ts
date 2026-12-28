import { z } from 'zod'
import { pluginWorkspaceIdSchema } from './plugin-host-api-workspace-methods'
import { pluginAgentSessionIdSchema } from './plugin-host-api-panel-methods'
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
        .max(PLUGIN_WORKSPACE_TERMINAL_LIMIT),
      /** The terminal of the focused pane in the tab in front, one of `terminals`. Absent when that
       *  tab is not a terminal, Orca does not know it, or the terminal is not listed. */
      activeTerminalId: z.string().min(1).max(PLUGIN_TERMINAL_ID_MAX_LENGTH).optional(),
      /** The agent session the tab in front shows, a terminal or a native chat, as `agents.list`
       *  names it in `sessionId`. Only plugins granted `agent:read` get it. Absent when that tab
       *  shows no agent or Orca has no session id for it. */
      activeSessionId: pluginAgentSessionIdSchema.optional()
    })
    .strict()
    .nullable()
)
