import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { PLUGIN_EVENT_NAMES } from '../contributions/plugin-event-contribution'
import { ALL_SURFACES, FRAMES_ONLY, spec } from './plugin-host-method-spec'
import { pluginWorkspaceIdSchema } from './plugin-host-api-workspace-methods'
import { AGENT_STATUS_STATES } from '../../agent-status/contracts/agent-status-types'
import { AGENT_CONTEXT_USAGE_BASES } from '../../agent-session/conversation-context/structured-agent-session-context-usage'
import {
  AGENT_SESSION_EFFORT_MAX_LENGTH,
  AGENT_SESSION_MODEL_ID_MAX_LENGTH
} from '../../agent-session/options/protocol/agent-session-execution-options'
import { hasUnsafeProviderSessionIdChars } from '../../agent-session/lifecycle/agent-session-resume'
import {
  PLUGIN_PANEL_REQUEST_MAX_TIMEOUT_MS,
  pluginBridgeNameSchema
} from './plugin-panel-bridge-protocol'

/** An agent's own session id, as it reports it; `agent.resume` takes it. */
export const pluginAgentSessionIdSchema = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(512)
    .refine(
      (id) => id === id.trim() && !id.startsWith('-') && !hasUnsafeProviderSessionIdChars(id),
      'invalid session id'
    )
)

const pluginRequestParams = lazyZodSchema(() =>
  z.strictObject({
    name: pluginBridgeNameSchema,
    input: z.json().optional(),
    /** How long the worker may take; it sees an aborted `signal` past it. */
    timeoutMs: z.number().int().min(1).max(PLUGIN_PANEL_REQUEST_MAX_TIMEOUT_MS).optional()
  })
)
const pluginRequestResult = lazyZodSchema(() => z.object({ output: z.json() }))

export const PLUGIN_AGENT_LIST_LIMIT = 50
export const PLUGIN_AGENT_TASK_TITLE_MAX = 512
export const PLUGIN_AGENT_MODEL_ID_MAX = AGENT_SESSION_MODEL_ID_MAX_LENGTH
export const PLUGIN_AGENT_REASONING_EFFORT_MAX = AGENT_SESSION_EFFORT_MAX_LENGTH

const pluginAgentContextUsageSchema = lazyZodSchema(() =>
  z.object({
    usedTokens: z.number().finite().nonnegative().nullable(),
    capacityTokens: z.number().finite().positive().nullable(),
    percentage: z.number().finite().nonnegative().nullable(),
    basis: z.enum(AGENT_CONTEXT_USAGE_BASES),
    capturedAt: z.number().finite().nullable()
  })
)
const agentsListParams = lazyZodSchema(() =>
  z
    .strictObject({
      /** A workspace by the id `workspace.list` gives, instead of the focused one (host API 1.10;
       *  older hosts refuse it with `invalid_params`). */
      workspaceId: pluginWorkspaceIdSchema.optional()
    })
    .optional()
)
const agentsListResult = lazyZodSchema(() =>
  z.object({
    agents: z
      .array(
        z.object({
          /** Its terminal, as `workspace.readContext` and `terminal.sendText` name it; null when
           *  Orca cannot tie the agent's pane to a terminal it lists. */
          terminalId: z.string().min(1).max(1024).nullable(),
          title: z.string().max(512).nullable(),
          /** Which agent runs there (`claude`, `codex`, ...), when Orca knows. */
          agent: z.string().max(128).nullable(),
          state: z.enum(AGENT_STATUS_STATES),
          /** When it entered `state`, in ms since the epoch. */
          stateStartedAt: z.number().finite(),
          /** The agent's own session id, which `agent.resume` takes; null when Orca has none.
           *  Absent before host API 1.8. */
          sessionId: pluginAgentSessionIdSchema.nullable().optional(),
          /** The orchestration task Orca dispatched to this agent and that is still open, with its
           *  title (`''` when the task has none); null when it runs none, including once its task
           *  completed or failed. Absent before host API 1.9. */
          task: z
            .object({ title: z.string().max(PLUGIN_AGENT_TASK_TITLE_MAX) })
            .nullable()
            .optional(),
          /** The agent's effective model id, when known; null when unknown. */
          modelId: z.string().max(PLUGIN_AGENT_MODEL_ID_MAX).nullable().optional(),
          /** The agent's effective reasoning effort, when known; null when unknown. */
          reasoningEffort: z.string().max(PLUGIN_AGENT_REASONING_EFFORT_MAX).nullable().optional(),
          /** Latest context window occupancy, or null when the chat has never reported usage. */
          contextUsage: pluginAgentContextUsageSchema.nullable().optional()
        })
      )
      .max(PLUGIN_AGENT_LIST_LIMIT)
  })
)

const eventsSubscribeParams = lazyZodSchema(() =>
  z.strictObject({ event: z.enum(PLUGIN_EVENT_NAMES) })
)
const eventsSubscribeResult = lazyZodSchema(() => z.object({ ok: z.literal(true) }))

/** Panels and their own worker; spread into PLUGIN_HOST_API. */
export const PLUGIN_PANEL_BRIDGE_API = {
  'plugin.request': spec({
    summary:
      "Asks the plugin's own worker to run the handler it registered with `orca.panels.handle(name)`, starting the worker if needed; resolves with what the handler returned. `unknown_method` when no handler has that name.",
    since: 2,
    scope: 'plugin-private',
    capability: null,
    mutation: false,
    surfaces: FRAMES_ONLY,
    params: pluginRequestParams,
    result: pluginRequestResult
  }),
  'agents.list': spec({
    summary:
      'The agents in the focused workspace, or in the one `workspaceId` names (rejected when no workspace has it): their terminal, title, agent kind, status, session, dispatched task, effective model/effort and context usage. `agent.status.changed` reports status changes after; poll `agents.list` for model, reasoning effort and context usage updates. `blocked` and `waiting` both mean the agent needs a person; which one appears depends on the agent.',
    since: 2,
    paramsSince: { workspaceId: 10 },
    scope: 'any-workspace',
    capability: 'agent:read',
    mutation: false,
    surfaces: ALL_SURFACES,
    params: agentsListParams,
    result: agentsListResult
  }),
  'events.subscribe': spec({
    summary:
      "Delivers a workspace, agent or editor event to this panel as `orca.on(event)`; needs the event's read capability, when it has one. The frame APIs call it for you.",
    since: 2,
    scope: 'plugin-private',
    capability: null,
    mutation: false,
    surfaces: FRAMES_ONLY,
    params: eventsSubscribeParams,
    result: eventsSubscribeResult
  })
}
