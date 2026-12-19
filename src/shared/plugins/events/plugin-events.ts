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
  PLUGIN_HOST_ID_MAX_LENGTH,
  pluginWorkspaceIdSchema
} from '../workers/plugin-host-api-workspace-methods'
import { pluginAgentSessionIdSchema } from '../workers/plugin-host-api-panel-methods'

/**
 * Payload contracts for the v0 plugin event set (workspace lifecycle + agent
 * status only). Payloads are bounded projections — never raw runtime
 * objects — so nothing sensitive (absolute repo paths beyond the worktree's
 * own, remotes, credentials) can leak through the event stream.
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

export const PLUGIN_AUTOMATION_RUN_FINISHED_STATUSES = [
  'completed',
  'skipped_precheck',
  'skipped_missed',
  'skipped_unavailable',
  'skipped_needs_interactive_auth',
  'dispatch_failed'
] as const

export const PLUGIN_AUTOMATION_RUN_TRIGGERS = ['scheduled', 'manual', 'event'] as const

export const automationRunFinishedPayloadSchema = lazyZodSchema(() =>
  z.object({
    automationId: z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH),
    runId: z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH),
    trigger: z.enum(PLUGIN_AUTOMATION_RUN_TRIGGERS),
    status: z.enum(PLUGIN_AUTOMATION_RUN_FINISHED_STATUSES),
    scheduledFor: z.number().finite().nullable(),
    startedAt: z.number().finite().nullable(),
    finishedAt: z.number().finite().positive(),
    workspaceId: pluginWorkspaceIdSchema.optional(),
    sessionId: pluginAgentSessionIdSchema.optional()
  })
)

export const PLUGIN_EVENT_PAYLOAD_SCHEMAS = {
  'workspace.created': workspaceCreatedPayloadSchema,
  'workspace.removed': workspaceRemovedPayloadSchema,
  'agent.status.changed': agentStatusChangedPayloadSchema,
  'workspace.changed': workspaceChangedPayloadSchema,
  'editor.typography.changed': pluginEditorTypographySchema,
  'automation.run.finished': automationRunFinishedPayloadSchema
} satisfies Record<PluginEventName, z.ZodType>

/** One line per event for the generated reference and author typings. */
export const PLUGIN_EVENT_SUMMARIES: Record<PluginEventName, string> = {
  'workspace.created':
    'A worktree workspace was created; `workspaceListId` (host API 1.7) is the id `workspace.list` gives it.',
  'workspace.removed':
    'A worktree workspace was removed; `workspaceListId` (host API 1.7) is the id `workspace.list` gave it.',
  'agent.status.changed':
    'An agent in a terminal pane changed status; `workspaceId` is null when Orca cannot tie the pane to a workspace, `workspaceListId` (host API 1.7) is the id `workspace.list` gives that workspace, `terminalId` names its terminal when Orca lists it, and `sessionId` (host API 1.8) is what `agent.resume` takes. `blocked` and `waiting` both mean the agent needs a person; which one appears depends on the agent.',
  'workspace.changed':
    'The focused workspace changed, or its terminals were opened, closed or renamed; `context` is what `workspace.readContext` now answers, its `workspaceId` included. Each new subscriber first gets the current context.',
  'editor.typography.changed':
    "What Orca's file editor uses changed (a setting or the editor zoom); the payload is what `editor.readTypography` now answers. Needs no capability.",
  'automation.run.finished':
    'An automation run reached a final status; requires `automation:read`, carries no prompt text, and includes optional `workspaceId` and `sessionId` when the run had a workspace or agent session.'
}

export type PluginEventPayload<E extends PluginEventName> = z.infer<
  (typeof PLUGIN_EVENT_PAYLOAD_SCHEMAS)[E]
>

export type PluginAgentStatusChangedPayload = z.infer<typeof agentStatusChangedPayloadSchema>
export type PluginAutomationRunFinishedPayload = z.infer<typeof automationRunFinishedPayloadSchema>
