import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isTuiAgent } from '../../agent-launch/catalog/tui-agent-config'
import {
  PLUGIN_HOST_TEXT_MAX_LENGTH,
  pluginTerminalIdSchema,
  pluginWorkspaceIdSchema
} from './plugin-host-api-common-schemas'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

/** An agent Orca knows: `claude`, `codex`, `antigravity`, ... */
export const pluginAgentSchema = lazyZodSchema(() =>
  z.string().min(1).max(64).refine(isTuiAgent, 'unknown agent')
)

export const PLUGIN_AGENT_MODEL_LIST_LIMIT = 500
export const PLUGIN_AGENT_MODEL_DESCRIPTION_MAX_LENGTH = 1024
export const PLUGIN_AGENT_MODEL_EFFORT_DESCRIPTION_MAX_LENGTH = 512

const workspaceId = pluginWorkspaceIdSchema
const terminalId = pluginTerminalIdSchema

const agentsCatalogParams = lazyZodSchema(() => z.strictObject({ workspaceId }))
const agentsCatalogResult = lazyZodSchema(() =>
  z.object({
    agents: z.array(
      z.object({
        /** What `agent.launch` and `agents.models` take. */
        id: pluginAgentSchema,
        name: z.string().max(120),
        /** The person's default agent for a new launch. */
        default: z.boolean(),
        launch: z.object({
          /** Surfaces this agent can ever use; host, workspace and account support can still narrow them. */
          surfaces: z
            .array(z.enum(['chat', 'terminal']))
            .min(1)
            .max(2),
          /** Where a launch-time model choice can apply. */
          model: z.enum(['none', 'terminal', 'chat', 'both']),
          /** At least one model or unknown-model mapping offers a launch-time effort choice. */
          effort: z.boolean(),
          /** `dynamic` can read the provider's models for this workspace; `static` has built-in rows. */
          modelCatalog: z.enum(['none', 'static', 'dynamic'])
        })
      })
    )
  })
)

const agentsModelsParams = lazyZodSchema(() =>
  z.strictObject({
    workspaceId,
    agent: pluginAgentSchema,
    /** The launch surface the effort choices apply to; default `terminal`, as `agent.launch` is today. */
    surface: z.enum(['chat', 'terminal']).optional()
  })
)
const agentModelEffort = lazyZodSchema(() =>
  z.object({
    /** What `agent.launch`'s `effort` takes. */
    value: z.string().min(1).max(64),
    label: z.string().max(120),
    description: z.string().max(PLUGIN_AGENT_MODEL_EFFORT_DESCRIPTION_MAX_LENGTH).optional()
  })
)
const agentsModelsResult = lazyZodSchema(() =>
  z.object({
    agent: pluginAgentSchema,
    /** `listed`: the provider answered; `builtin`: built-in rows; `listing`: discovery is still pending. */
    status: z.enum(['listed', 'builtin', 'listing']),
    models: z
      .array(
        z.object({
          /** What `agent.launch`'s `model` takes. */
          id: z.string().min(1).max(256),
          label: z.string().max(256),
          description: z.string().max(PLUGIN_AGENT_MODEL_DESCRIPTION_MAX_LENGTH).optional(),
          isDefault: z.boolean(),
          defaultEffort: z.string().max(64).optional(),
          efforts: z.array(agentModelEffort).max(32)
        })
      )
      .max(PLUGIN_AGENT_MODEL_LIST_LIMIT),
    truncated: z.boolean()
  })
)

const agentLaunchParams = lazyZodSchema(() =>
  z.strictObject({
    workspaceId,
    agent: pluginAgentSchema,
    /** Sent to the agent as its first message. */
    prompt: z.string().min(1).max(PLUGIN_HOST_TEXT_MAX_LENGTH).optional(),
    /** A provider model id from `agents.models`; host API 1.11. */
    model: z.string().min(1).max(256).optional(),
    /** A reasoning effort the chosen model lists; requires `model`. Host API 1.11. */
    effort: z.string().min(1).max(64).optional()
  })
)
const agentLaunchResult = lazyZodSchema(() =>
  z.object({
    /** The agent's terminal, as `terminal.read` and `terminal.sendText` take it. */
    terminalId
  })
)

export const PLUGIN_AGENT_ACTIONS_API = {
  'agents.catalog': spec({
    summary:
      'Lists the enabled agent CLIs installed where a workspace runs, with their launch-time model/effort and surface capabilities. Models themselves come from `agents.models`.',
    since: 11,
    scope: 'any-workspace',
    capability: 'agent:read',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: agentsCatalogParams,
    result: agentsCatalogResult
  }),
  'agents.models': spec({
    summary:
      'Lists the launch-time models and reasoning efforts one agent supports in a workspace. `surface` chooses terminal or chat effort choices, defaulting to terminal. `status` is `listed` when the provider answered, `builtin` for built-in rows, or `listing` while discovery is pending.',
    since: 11,
    scope: 'any-workspace',
    capability: 'agent:read',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: agentsModelsParams,
    result: agentsModelsResult
  }),
  'agent.launch': spec({
    summary:
      "Starts an agent's CLI in a new terminal of a workspace, in the background, and returns as soon as it starts; a `prompt` is sent once the agent is ready. `model` and `effort` (host API 1.11) choose launch preferences where the agent supports them.",
    since: 3,
    paramsSince: { model: 11, effort: 11 },
    scope: 'any-workspace',
    capability: 'agent:launch',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: agentLaunchParams,
    result: agentLaunchResult
  })
}
