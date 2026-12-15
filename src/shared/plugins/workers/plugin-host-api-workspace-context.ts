import { z } from 'zod'
import { pluginWorkspaceIdSchema } from './plugin-host-api-workspace-methods'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const PLUGIN_WORKSPACE_TERMINAL_LIMIT = 50
export const PLUGIN_WORKSPACE_LABEL_MAX_LENGTH = 512
export const PLUGIN_TERMINAL_ID_MAX_LENGTH = 1024
export const PLUGIN_ACTIVE_AGENT_ID_MAX_LENGTH = 512
export const PLUGIN_ACTIVE_AGENT_NAME_MAX_LENGTH = 128

/** The agent in the focused tab of the focused workspace; never a path. `providerSessionId` and
 *  `agent` are null without the `agent:read` capability. A plain shell is `surface: 'terminal'`
 *  with its `terminalId` and no agent fields. */
export const pluginActiveAgentSchema = lazyZodSchema(() =>
  z
    .object({
      surface: z.enum(['chat', 'terminal']),
      /** Orca's own id for the conversation (its /clear root); null for a plain shell. */
      orcaSessionId: z.string().min(1).max(PLUGIN_ACTIVE_AGENT_ID_MAX_LENGTH).nullable(),
      /** The agent's own session id, which `agent.resume` takes; null when unknown, not granted, or
       *  for a chat on a paired remote host. */
      providerSessionId: z.string().min(1).max(PLUGIN_ACTIVE_AGENT_ID_MAX_LENGTH).nullable(),
      /** The terminal the agent runs in; null for a chat or when no plugin terminal id matches it. */
      terminalId: z.string().min(1).max(PLUGIN_TERMINAL_ID_MAX_LENGTH).nullable(),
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
      /** The focused tab's agent: null when the focused tab is not a chat or terminal, absent when
       *  Orca cannot tell, and on older hosts; a panel checks for the field. */
      activeAgent: pluginActiveAgentSchema.nullable().optional()
    })
    .strict()
    .nullable()
)
