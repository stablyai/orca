import { z } from 'zod'
import { pluginWorkspaceIdSchema } from './plugin-host-api-workspace-methods'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const PLUGIN_WORKSPACE_TERMINAL_LIMIT = 50
export const PLUGIN_WORKSPACE_LABEL_MAX_LENGTH = 512
export const PLUGIN_TERMINAL_ID_MAX_LENGTH = 1024
export const PLUGIN_WORKSPACE_TAB_LIMIT = 200
export const PLUGIN_TAB_ID_MAX_LENGTH = 1024

export const PLUGIN_WORKSPACE_TAB_KINDS = ['terminal', 'chat', 'editor', 'browser'] as const

/** What `workspace.readContext` answers and `workspace.changed` carries. */
export const pluginWorkspaceContextSchema = lazyZodSchema(() =>
  z
    .object({
      /** The id `workspace.list` gives this workspace, which every workspace method takes: its
       *  `identity:` or `folder:` id, or for a workspace with no identity its raw id, which embeds
       *  its path and so reaches workers only, never panels or editors. Absent before host API 1.7;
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
      /** The focused workspace's published session tabs (terminal, chat, editor, browser) in the
       *  desktop tab bar's order: groups left to right, each in its own tab order, a split
       *  terminal's panes as consecutive entries. Desktop-only tabs outside session sync (such as
       *  simulators, rooms and unified diffs) are omitted, and at most 200 are listed. An
       *  editor tab is titled by its file name alone and a title holding a URL is blank; any other
       *  title is what the user, page or program set. Absent until the host holds a tab list for
       *  the workspace (and on hosts before this field); `[]` is a known empty list. A paired
       *  server's tabs carry no `terminalId`. */
      tabs: z
        .array(
          z
            .object({
              id: z.string().min(1).max(PLUGIN_TAB_ID_MAX_LENGTH),
              kind: z.enum(PLUGIN_WORKSPACE_TAB_KINDS),
              /** A browser tab with no page title yet has an empty title. */
              title: z.string().max(PLUGIN_WORKSPACE_LABEL_MAX_LENGTH),
              /** The `terminals` entry this tab shows; null for any other tab or an unmatched pane. */
              terminalId: z.string().min(1).max(PLUGIN_TERMINAL_ID_MAX_LENGTH).nullable(),
              /** A chat tab's Orca session id (what Copy Orca Session ID gives), null for any other
               *  tab. It is not the provider's session id, so `agent.resume` does not take it. */
              orcaSessionId: z.string().min(1).max(128).nullable()
            })
            .strict()
        )
        .max(PLUGIN_WORKSPACE_TAB_LIMIT)
        .optional()
    })
    .strict()
    .nullable()
)
