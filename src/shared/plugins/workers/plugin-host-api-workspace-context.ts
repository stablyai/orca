import { z } from 'zod'
import { pluginWorkspaceIdSchema } from './plugin-host-api-workspace-methods'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { pluginAgentSessionIdSchema } from './plugin-host-api-panel-methods'
import { isAgentSessionId } from '../../agent-session/lifecycle/agent-session-record'

export const PLUGIN_WORKSPACE_TERMINAL_LIMIT = 50
export const PLUGIN_WORKSPACE_LABEL_MAX_LENGTH = 512
export const PLUGIN_TERMINAL_ID_MAX_LENGTH = 1024
export const PLUGIN_ACTIVE_AGENT_NAME_MAX_LENGTH = 128

/** The chat or terminal tab focused in the workspace, as `workspace.readContext` names it. */
export const pluginActiveAgentSchema = lazyZodSchema(() =>
  z
    .object({
      surface: z.enum(['chat', 'terminal']),
      /** A chat's Orca session id, the one Copy Orca Session ID gives; null for a terminal. */
      orcaSessionId: z.string().refine(isAgentSessionId).nullable(),
      /** The agent's own session id (Claude's session id, Codex's thread id), the `sessionId` of
       *  `agents.list` and `agent.status.changed`. Null without `agent:read`, or while Orca does
       *  not know it yet; `workspace.changed` fires when it appears. */
      providerSessionId: pluginAgentSessionIdSchema.nullable(),
      /** A terminal's id, as `terminals` and `terminal.sendText` name it; null for a chat, or a
       *  terminal Orca does not list. */
      terminalId: z.string().min(1).max(PLUGIN_TERMINAL_ID_MAX_LENGTH).nullable(),
      /** The agent, e.g. `claude` or `codex`. Null without `agent:read`, or for a terminal no
       *  agent runs in. */
      agent: z.string().min(1).max(PLUGIN_ACTIVE_AGENT_NAME_MAX_LENGTH).nullable()
    })
    .strict()
)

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
      /** The chat or terminal tab Orca's main window shows in this workspace; null when it shows
       *  another kind (an editor, a browser) or none; absent when Orca cannot tell, as for a
       *  workspace on a paired host, and on Orca without the field. No host API minor marks it, so
       *  check for the field. `workspace.changed` fires when it changes. */
      activeAgent: pluginActiveAgentSchema.nullable().optional()
    })
    .strict()
    .nullable()
)
