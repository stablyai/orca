import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { pluginAgentSessionIdSchema } from './plugin-host-api-panel-methods'
import {
  PLUGIN_HOST_ID_MAX_LENGTH,
  pluginWorkspaceIdSchema
} from './plugin-host-api-workspace-methods'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

/** Host API 1.9: the agent sessions Orca's Agent Session History lists on this computer. */

export const PLUGIN_AGENT_SESSION_LIST_LIMIT = 200
export const PLUGIN_AGENT_SESSION_LIST_DEFAULT = 50
export const PLUGIN_AGENT_SESSION_TITLE_MAX = 512

/** Host API 1.11: where Orca's Agent Session History looks for sessions on this computer. */

const agentScanRootsParams = lazyZodSchema(() => z.strictObject({}).optional())

const agentScanRootsResult = lazyZodSchema(() =>
  z.object({
    /** One entry per agent and kind whose sessions Orca scans, paths deduplicated. */
    roots: z
      .array(
        z.object({
          /** Which agent's sessions live under these roots (`claude`, `codex`, ...). */
          agent: z.string().max(128),
          /** What the paths hold: `sessions` (transcript folders or files) or `database` (a
           *  journal or state database Orca reads). */
          kind: z.enum(['sessions', 'database']),
          /** Absolute paths on this computer, as Orca resolves them (WSL paths included on
           *  Windows). Empty when this agent has no roots here. */
          paths: z.array(z.string().min(1).max(4096)).max(256)
        })
      )
      .max(64),
    /** False when no confirmed running list was read: WSL rows are then unknown, not gone. */
    wslConfirmed: z.boolean()
  })
)

const agentListSessionsParams = lazyZodSchema(() =>
  z
    .strictObject({
      /** Only this workspace's sessions, as `workspace.list` gives its id. */
      workspaceId: pluginWorkspaceIdSchema.optional(),
      /** At most this many, newest first; default 50. */
      limit: z.number().int().min(1).max(PLUGIN_AGENT_SESSION_LIST_LIMIT).optional()
    })
    .optional()
)
const agentListSessionsResult = lazyZodSchema(() =>
  z.object({
    sessions: z
      .array(
        z.object({
          /** What `agent.resume` takes. */
          sessionId: pluginAgentSessionIdSchema,
          /** Which agent ran it (`claude`, `codex`, ...). */
          agent: z.string().max(128),
          /** The session's name, or a stand-in such as the start of its first message. */
          title: z.string().max(PLUGIN_AGENT_SESSION_TITLE_MAX),
          /** The workspace it ran in, as `workspace.list` gives its id; null when none of this
           *  computer's workspaces holds the folder it ran in. Workspaces on SSH hosts, and on WSL
           *  or paired hosts Orca reaches through its runtime (`runtime:` hosts), never match. */
          workspaceId: pluginWorkspaceIdSchema.nullable(),
          /** The host whose history lists it; always `local` (this computer) for now: paired
           *  runtime hosts' history is not listed. */
          hostId: z.string().max(PLUGIN_HOST_ID_MAX_LENGTH),
          branch: z.string().max(512).nullable(),
          /** Milliseconds since the epoch; null when the session does not record it. */
          createdAt: z.number().finite().nullable(),
          /** Milliseconds since the epoch: its last activity. */
          updatedAt: z.number().finite(),
          messageCount: z.number().int().nonnegative(),
          totalTokens: z.number().int().nonnegative(),
          /** An Orca terminal runs it now. */
          running: z.boolean()
        })
      )
      .max(PLUGIN_AGENT_SESSION_LIST_LIMIT),
    /** More sessions may match than were returned: past `limit`, or the history read stopped at
     *  its budget (the newest 200 overall, or about 200 per agent for one workspace). */
    truncated: z.boolean()
  })
)

export const PLUGIN_AGENT_HISTORY_API = {
  'agent.listSessions': spec({
    summary:
      "Past agent sessions in Orca's Agent Session History on this computer (WSL distributions included on Windows), newest first: title, agent, workspace, branch, times, message and token counts, and whether an Orca terminal here runs it. Leaves out Antigravity IDE conversations and subagent transcripts, and never gives the conversation or file paths, though a title can be the start of its first message. `agent.resume` resumes one by its `sessionId`, for agents that resume by id.",
    since: 9,
    scope: 'any-workspace',
    capability: 'history:read',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: agentListSessionsParams,
    result: agentListSessionsResult
  }),
  'history.listScanRoots': spec({
    summary:
      "The folders and databases Orca's Agent Session History scans for sessions on this computer (WSL distributions included on Windows), per agent: where sessions live, so external tools can index them without hard-coding Orca's layout. Paths are sensitive: they need their own `history:paths` capability, and the answer changes as accounts are added, removed or moved. Sessions that exist only in Orca's journal database appear as `database` roots under each agent whose sessions the journal holds.",
    since: 11,
    scope: 'any-workspace',
    capability: 'history:paths',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: agentScanRootsParams,
    result: agentScanRootsResult
  })
}
