import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { pluginAgentSessionIdSchema } from './plugin-host-api-panel-methods'
import {
  PLUGIN_HOST_ID_MAX_LENGTH,
  pluginWorkspaceIdSchema
} from './plugin-host-api-workspace-methods'
import { pluginSessionReferenceSchema } from './plugin-session-reference'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

/** Host API 1.9: the agent sessions Orca's Agent Session History lists on this computer. */

export const PLUGIN_AGENT_SESSION_LIST_LIMIT = 200
export const PLUGIN_AGENT_SESSION_LIST_DEFAULT = 50
export const PLUGIN_AGENT_SESSION_TITLE_MAX = 512

// A native chat keeps its ID across agent switches. Provider and workspace IDs are not owners.
const localChatKey = lazyZodSchema(() =>
  pluginSessionReferenceSchema.pick({ hostId: true, chatId: true }).required()
)

const agentListSessionsParams = lazyZodSchema(() =>
  z
    .strictObject({
      /** Include the native owner if known. Requires history:check-deletions (host API 1.11). */
      includeChatIds: z.literal(true).optional(),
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
          /** The history row id. For journal-only rows it can be an Orca session id. */
          sessionId: pluginAgentSessionIdSchema,
          /** Verified local owner, when requested and available (host API 1.11). */
          chatId: pluginAgentSessionIdSchema.optional(),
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
      "Past agent sessions in Orca's Agent Session History on this computer (WSL distributions included on Windows), newest first: title, agent, workspace, branch, times, message and token counts, and whether an Orca terminal here runs it. Leaves out Antigravity IDE conversations and subagent transcripts, and never gives the conversation or file paths, though a title can be the start of its first message. `agent.resume` resumes one by its `sessionId`, for agents that resume by id. From 1.11, pass `includeChatIds: true` with `history:check-deletions` to also receive native chat IDs where known. From 1.11, Pi IDs containing a slash or backslash or matching the reserved key format become opaque keys. See the plugin authoring guide to migrate saved keys locally.",
    since: 9,
    scope: 'any-workspace',
    capability: 'history:read',
    paramCapabilities: { includeChatIds: 'history:check-deletions' },
    mutation: false,
    surfaces: WORKER_ONLY,
    params: agentListSessionsParams,
    result: agentListSessionsResult
  }),
  'agent.checkSessionDeletions': spec({
    summary:
      'Checks 1–200 local native chat keys. Only returns submitted hostId and chatId pairs confirmed as deleted on this host, in input order. A chat keeps its ID when switching agents. Never substitute a provider session ID. Keep bookmarks without a verified chatId or local deletion evidence. Retry on `unavailable`. Tab closures and deleted transcript files do not count.',
    since: 11,
    scope: 'any-workspace',
    capability: 'history:check-deletions',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: lazyZodSchema(() =>
      z.strictObject({
        sessions: z.array(localChatKey).min(1).max(PLUGIN_AGENT_SESSION_LIST_LIMIT)
      })
    ),
    result: lazyZodSchema(() =>
      z.object({
        deleted: z.array(localChatKey).max(PLUGIN_AGENT_SESSION_LIST_LIMIT)
      })
    )
  })
}
