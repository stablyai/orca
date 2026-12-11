import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { AGENT_STATUS_STATES } from '../../agent-status/contracts/agent-status-types'
import { AGENT_TURN_OUTCOMES } from '../../agent-status/lifecycle/agent-turn-outcome'
import type { PluginEventName } from '../manifest/plugin-manifest'
import {
  PLUGIN_TERMINAL_ID_MAX_LENGTH,
  PLUGIN_WORKSPACE_LABEL_MAX_LENGTH,
  pluginWorkspaceContextSchema
} from '../workers/plugin-host-api'
import { pluginEditorTypographySchema } from '../workers/plugin-host-api-editor-typography'
import {
  pluginProjectSchema,
  pluginWorkspaceIdSchema
} from '../workers/plugin-host-api-workspace-methods'
import { pluginAgentSessionIdSchema } from '../workers/plugin-host-api-panel-methods'

/**
 * Payload contracts for the plugin event set. Each is a bounded projection covered by
 * the event domain's read grant, never raw runtime objects, remotes or credentials.
 */

/** Plugins see `main`, not the `refs/heads/main` Orca tracks internally. */
export function shortPluginBranchName(branch: string): string {
  return branch.replace(/^refs\/heads\//, '')
}

/** The id `workspace.list` gives the workspace, which every workspace method takes; `workspaceId`
 *  is Orca's raw id, which they take too but which differs from it for most worktrees. Absent
 *  before host API 1.7. */
const workspaceListId = lazyZodSchema(() => pluginWorkspaceIdSchema.optional())

const workspaceIdentity = () => ({
  workspaceId: z.string().min(1).max(2048),
  workspaceListId,
  /** Folder workspaces have no branch; only worktrees emit lifecycle events today. */
  kind: z.enum(['worktree', 'folder'])
})

export const workspaceCreatedPayloadSchema = lazyZodSchema(() =>
  z.object({
    ...workspaceIdentity(),
    path: z
      .string()
      .min(1)
      .max(32 * 1024),
    branch: z.string().max(1024)
  })
)

export const workspaceRemovedPayloadSchema = lazyZodSchema(() =>
  z.object({
    ...workspaceIdentity(),
    path: z
      .string()
      .min(1)
      .max(32 * 1024)
  })
)

export const agentStatusChangedPayloadSchema = lazyZodSchema(() =>
  z.object({
    workspaceId: z.string().min(1).max(2048).nullable(),
    /** Absent too while `workspaceId` is null. */
    workspaceListId,
    paneKey: z.string().min(1).max(2048),
    /** The pane's terminal, as `workspace.readContext` and `terminal.sendText` name it; absent when
     *  Orca cannot tie the pane to a terminal it lists. */
    terminalId: z.string().min(1).max(PLUGIN_TERMINAL_ID_MAX_LENGTH).optional(),
    /** The pane's name, or its terminal title. */
    title: z.string().max(PLUGIN_WORKSPACE_LABEL_MAX_LENGTH).optional(),
    /** The combined status the user sees: `working` while the main agent or any live child works. */
    state: z.enum(AGENT_STATUS_STATES),
    receivedAt: z.number().finite().positive(),
    /** Distinguish the main agent from combined child activity; absent on older hosts or without main-agent evidence. State keeps its meaning. */
    mainAgent: z
      .object({
        state: z.enum(AGENT_STATUS_STATES),
        /** The verdict on the main agent's last finished turn, the provider's or else the host-observed end
         *  (`interruption`, `unconfirmed`); present only while `state` is done. */
        outcome: z.enum(AGENT_TURN_OUTCOMES).optional(),
        // Why: the same bound the row normalizer applies; a stricter one here would reject the whole event.
        /** Stamped by the host the agent runs on (an SSH host's own clock), unlike `receivedAt`. */
        stateStartedAt: z.number().finite()
      })
      .optional(),
    /** The agent's own session id, which `agent.resume` takes; absent when Orca has none, and
     *  before host API 1.8. */
    sessionId: pluginAgentSessionIdSchema.optional()
  })
)

export const workspaceChangedPayloadSchema = lazyZodSchema(() =>
  z.object({
    /** What `workspace.readContext` answers now; null when no workspace is focused. */
    context: pluginWorkspaceContextSchema
  })
)

export const projectEventPayloadSchema = lazyZodSchema(() =>
  z.object({
    /** The bounded row from `project.list`; on removal, its last known value. Key by hostId and id. */
    project: pluginProjectSchema
  })
)

export const PLUGIN_EVENT_PAYLOAD_SCHEMAS = {
  'workspace.created': workspaceCreatedPayloadSchema,
  'workspace.removed': workspaceRemovedPayloadSchema,
  'project.added': projectEventPayloadSchema,
  'project.removed': projectEventPayloadSchema,
  'project.changed': projectEventPayloadSchema,
  'agent.status.changed': agentStatusChangedPayloadSchema,
  'workspace.changed': workspaceChangedPayloadSchema,
  'editor.typography.changed': pluginEditorTypographySchema
} satisfies Record<PluginEventName, z.ZodType>

/** One line per event for the generated reference and author typings. */
export const PLUGIN_EVENT_SUMMARIES: Record<PluginEventName, string> = {
  'workspace.created':
    'A worktree workspace was created; `workspaceListId` (host API 1.7) is the id `workspace.list` gives it.',
  'workspace.removed':
    'A worktree workspace was removed; `workspaceListId` (host API 1.7) is the id `workspace.list` gave it.',
  'project.added':
    'A project entered the catalog after subscription; `project` is its `project.list` row, identified by both `hostId` and `id`. Live events do not replay existing projects: read `project.list` when starting. Catalogs that cannot be read completely suspend notifications.',
  'project.removed':
    'A project left the visible catalog; `project` is its last complete `project.list` row, identified by both `hostId` and `id`. Host disconnection alone is not removal. An incomplete catalog never proves removal.',
  'project.changed':
    'A listed project changed name, path, kind or sidebar visibility; `project` is its current `project.list` row, identified by both `hostId` and `id`. No previous-project identity is inferred when a project is re-added.',
  'agent.status.changed':
    'An agent in a terminal pane changed status; `workspaceId` is null when Orca cannot tie the pane to a workspace, `workspaceListId` (host API 1.7) is the id `workspace.list` gives that workspace, `terminalId` names its terminal when Orca lists it, and `sessionId` (host API 1.8) is what `agent.resume` takes. `blocked` and `waiting` both mean the agent needs a person; which one appears depends on the agent.',
  'workspace.changed':
    'The focused workspace changed, or its terminals were opened, closed or renamed; `context` is what `workspace.readContext` now answers, its `workspaceId` included. Each new subscriber first gets the current context.',
  'editor.typography.changed':
    "What Orca's file editor uses changed (a setting or the editor zoom); the payload is what `editor.readTypography` now answers. Needs no capability."
}

export type PluginEventPayload<E extends PluginEventName> = z.infer<
  (typeof PLUGIN_EVENT_PAYLOAD_SCHEMAS)[E]
>

export type PluginAgentStatusChangedPayload = z.infer<typeof agentStatusChangedPayloadSchema>
