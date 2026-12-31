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
import { pluginWorkspaceIdSchema } from '../workers/plugin-host-api-workspace-methods'
import { pluginAgentSessionIdSchema } from '../workers/plugin-host-api-panel-methods'

/**
 * Payload contracts for plugin events. Payloads are bounded projections — never raw runtime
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

const workspaceCreatedPayloadSchema = lazyZodSchema(() =>
  z.object({
    ...workspaceIdentity(),
    path: z
      .string()
      .min(1)
      .max(32 * 1024),
    branch: z.string().max(1024)
  })
)

const workspaceRemovedPayloadSchema = lazyZodSchema(() =>
  z.object({
    ...workspaceIdentity(),
    path: z
      .string()
      .min(1)
      .max(32 * 1024)
  })
)

const agentStatusChangedPayloadSchema = lazyZodSchema(() =>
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

export const pluginChatToolSchema = lazyZodSchema(() =>
  z.enum([
    'shell',
    'bash',
    'read',
    'search',
    'list',
    'web_search',
    'edit',
    'write',
    'apply_patch',
    'other'
  ])
)

const agentToolCompletedPayloadSchema = lazyZodSchema(() =>
  z.object({
    agent: z.enum(['codex', 'pi']),
    chatId: z
      .string()
      .min(1)
      .max(512)
      .regex(/^[\w:.-]+$/),
    workspaceId: pluginWorkspaceIdSchema.optional(),
    callId: z.string().regex(/^[a-f0-9]{64}$/),
    tool: pluginChatToolSchema,
    outcome: z.enum(['completed', 'failed', 'interrupted', 'unverifiable']),
    exitCode: z.number().int().optional(),
    cursor: z.object({
      epoch: z
        .string()
        .min(1)
        .max(128)
        .regex(/^[\w:.-]+$/),
      sequence: z.number().int().positive(),
      index: z.number().int().nonnegative()
    })
  })
)

export const workspaceChangedPayloadSchema = lazyZodSchema(() =>
  z.object({
    /** What `workspace.readContext` answers now; null when no workspace is focused. */
    context: pluginWorkspaceContextSchema
  })
)

export const PLUGIN_EVENT_PAYLOAD_SCHEMAS = {
  'workspace.created': workspaceCreatedPayloadSchema,
  'workspace.removed': workspaceRemovedPayloadSchema,
  'agent.status.changed': agentStatusChangedPayloadSchema,
  'agent.tool.completed': agentToolCompletedPayloadSchema,
  'workspace.changed': workspaceChangedPayloadSchema,
  'editor.typography.changed': pluginEditorTypographySchema
} satisfies Record<PluginEventName, z.ZodType>

/** One line per event for the generated reference and author typings. */
export const PLUGIN_EVENT_SUMMARIES: Record<PluginEventName, string> = {
  'workspace.created':
    'A worktree workspace was created; `workspaceListId` (host API 1.7) is the id `workspace.list` gives it.',
  'workspace.removed':
    'A worktree workspace was removed; `workspaceListId` (host API 1.7) is the id `workspace.list` gave it.',
  'agent.status.changed':
    'An agent in a terminal pane changed status; `workspaceId` is null when Orca cannot tie the pane to a workspace, `workspaceListId` (host API 1.7) is the id `workspace.list` gives that workspace, `terminalId` names its terminal when Orca lists it, and `sessionId` (host API 1.8) is what `agent.resume` takes. `blocked` and `waiting` both mean the agent needs a person; which one appears depends on the agent.',
  'agent.tool.completed':
    'A tool finished in a live Codex or Pi chat. Delivery is best effort with no replay. Deduplicate by `callId`. Within each `chatId` and `cursor.epoch`, sort by `cursor.sequence` then `cursor.index`. Other writes share the sequence, so gaps cannot prove loss and a missing final event is undetectable. Never infer success from silence. `workspaceId` is omitted without a path-free id. Unlisted tools are `other`. `outcome` records the journal verdict, including refusals as failures. `exitCode` is present only when reported.',
  'workspace.changed':
    'The focused workspace changed, or its terminals were opened, closed or renamed; `context` is what `workspace.readContext` now answers, its `workspaceId` included. Each new subscriber first gets the current context.',
  'editor.typography.changed':
    "What Orca's file editor uses changed (a setting or the editor zoom); the payload is what `editor.readTypography` now answers. Needs no capability."
}

export type PluginAgentStatusChangedPayload = z.infer<typeof agentStatusChangedPayloadSchema>
