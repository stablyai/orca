import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { RESUMABLE_TUI_AGENTS } from '../../agent-session/lifecycle/agent-session-resume'
import { pluginAgentSessionIdSchema } from './plugin-host-api-panel-methods'
import { pluginResumeKey } from './plugin-agent-resume-key'
import {
  PLUGIN_HOST_ID_MAX_LENGTH,
  PLUGIN_HOST_TEXT_MAX_LENGTH,
  isPluginPlainLine,
  pluginAgentSchema,
  pluginLabelNameSchema,
  pluginTerminalIdSchema,
  pluginWorkspaceIdSchema
} from './plugin-host-api-workspace-methods'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

/** Host API 1.8: create workspaces and resume agents, as `orca worktree create` and a resume do. */

const workspaceCreateLinkedItemSchema = lazyZodSchema(() =>
  z
    .strictObject({
      type: z.enum(['issue', 'pr', 'mr']),
      /** Positive numeric id, or 0 when `identifier` carries the item key. */
      number: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
      /** Custom key shown on the workspace card (for example `PROJ-42` or `!128`). */
      identifier: z.string().trim().min(1).max(128).optional(),
      title: z.string().trim().min(1).max(512).optional(),
      url: z
        .string()
        .max(2048)
        .refine((value) => {
          try {
            const parsed = new URL(value)
            return parsed.protocol === 'https:' || parsed.protocol === 'http:'
          } catch {
            return false
          }
        }, 'url must be an http or https URL')
        .optional(),
      /** Optional task source id within this plugin. */
      sourceId: z.string().trim().min(1).max(128).optional(),
      /** Human-readable provider badge label shown on the workspace card. */
      providerLabel: z.string().trim().min(1).max(128).optional()
    })
    .refine(
      (item) => (item.number !== undefined && item.number > 0) || item.identifier !== undefined,
      {
        message: 'linkedItem requires a positive number or an identifier'
      }
    )
)

const workspaceCreateParams = lazyZodSchema(() =>
  z
    .strictObject({
      /** The project, as `project.list` gives its id. */
      projectId: z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH),
      /** The project's host, as `project.list` gives it; needed only when two hosts have it. */
      hostId: z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH).optional(),
      /** The workspace's name, which its branch takes too; Orca picks one when absent. */
      name: pluginLabelNameSchema.optional(),
      /** The branch or ref to start from; the project's default when absent. */
      baseBranch: z
        .string()
        .min(1)
        .max(255)
        .refine(
          (ref) => !ref.startsWith('-') && !/\s/.test(ref) && isPluginPlainLine(ref),
          'baseBranch must be a branch or ref name'
        )
        .optional(),
      /** Starts this agent in the new workspace once its setup has run; also needs `agent:launch`. */
      agent: pluginAgentSchema.optional(),
      /** Sent to `agent` as its first message. */
      prompt: z.string().min(1).max(PLUGIN_HOST_TEXT_MAX_LENGTH).optional(),
      /** `skip`: create it without the project's setup script. Absent: setup runs as the project's
       *  settings say, and a project set to ask is refused. */
      setup: z.literal('skip').optional(),
      /** Shows the new workspace in Orca's window; default false. */
      open: z.boolean().optional(),
      /** Optional issue, PR or MR from this plugin to attach to the created workspace. */
      linkedItem: workspaceCreateLinkedItemSchema.optional()
    })
    .refine((params) => params.prompt === undefined || params.agent !== undefined, {
      message: 'prompt requires agent',
      path: ['prompt']
    })
)
const workspaceCreateResult = lazyZodSchema(() =>
  z.object({
    /** The id `workspace.list` gives the new workspace. */
    workspaceId: pluginWorkspaceIdSchema,
    /** The agent's terminal, when `agent` was given. */
    terminalId: pluginTerminalIdSchema.optional()
  })
)

const agentResumeParams = lazyZodSchema(() =>
  z.strictObject({
    workspaceId: pluginWorkspaceIdSchema,
    /** The agent that ran the session; agents that resume from a transcript file are refused. */
    agent: z
      .enum(RESUMABLE_TUI_AGENTS)
      .refine((agent) => pluginResumeKey(agent) !== null, 'this agent cannot resume by session id'),
    /** The session, as `agents.list`, `agent.status.changed` and `agent.listSessions` give its
     *  `sessionId`. */
    sessionId: pluginAgentSessionIdSchema
  })
)
const agentResumeResult = lazyZodSchema(() =>
  z.object({
    /** The terminal the session runs in, as `terminal.read` and `terminal.sendText` take it. */
    terminalId: pluginTerminalIdSchema,
    /** False when an Orca terminal already ran this session; `terminalId` is that terminal. */
    started: z.boolean()
  })
)

export const PLUGIN_WORKSPACE_CREATE_API = {
  'workspace.create': spec({
    summary:
      "Creates a workspace (a new branch and worktree) in a Git project, local or SSH, and returns its id; with `agent`, starts that agent there once setup has run, in the background unless `open`; if the agent fails after the workspace exists, the error names its id. Orca's workspace-create and agent hooks run as for any create.",
    since: 8,
    scope: 'any-workspace',
    capability: 'workspace:create',
    paramCapabilities: { agent: 'agent:launch' },
    mutation: true,
    surfaces: WORKER_ONLY,
    params: workspaceCreateParams,
    result: workspaceCreateResult
  }),
  'agent.resume': spec({
    summary:
      "Resumes an agent's earlier session by its `sessionId` in a new terminal of a workspace, in the background; `started` is false when an Orca terminal already runs it. From host API 1.9, a session no Orca pane runs that Agent Session History lists on this computer (among the workspace's own sessions and the 200 newest) is prepared and started as Orca's own Resume does, in the agent account Orca would pick; only `agent:launch` is needed, since the plugin must already know the id. Other sessions, and workspaces on another host, resume by id. In WSL it uses the distro's default agent account, as `agent.launch` does.",
    since: 8,
    scope: 'any-workspace',
    capability: 'agent:launch',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: agentResumeParams,
    result: agentResumeResult
  })
}
