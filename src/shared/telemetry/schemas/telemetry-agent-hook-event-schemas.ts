import { z } from 'zod'
import { AGENT_HOOK_WRITE_TARGETS } from '../../agent-hook-listener/configuration/agent-hook-consent'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const agentHookProfileSchema = lazyZodSchema(() => z.enum(['new', 'not_new']))
export type AgentHookProfile = z.infer<typeof agentHookProfileSchema>

export const agentHookStateSchema = lazyZodSchema(() => z.enum(['on', 'off', 'waiting']))
export type AgentHookState = z.infer<typeof agentHookStateSchema>

export const agentHookSurfaceSchema = lazyZodSchema(() => z.enum(['terminal', 'chat']))
export type AgentHookSurface = z.infer<typeof agentHookSurfaceSchema>

export const AGENT_HOOK_SETUP_VALUES = [
  'installed',
  'partial',
  'not_installed',
  'error',
  'cli_not_found',
  'cli_presence_unknown',
  'hooks_disabled',
  'agent_disabled',
  'not_consented',
  'unknown'
] as const
export const agentHookSetupSchema = lazyZodSchema(() => z.enum(AGENT_HOOK_SETUP_VALUES))
export type AgentHookSetup = z.infer<typeof agentHookSetupSchema>

export const agentHookStartHostSchema = lazyZodSchema(() => z.enum(['local', 'ssh', 'wsl']))
export type AgentHookStartHost = z.infer<typeof agentHookStartHostSchema>

export const agentHookFirstHeardHostSchema = lazyZodSchema(() => z.enum(['local', 'wsl']))
export type AgentHookFirstHeardHost = z.infer<typeof agentHookFirstHeardHostSchema>

export const AGENT_HOOK_TELEMETRY_AGENTS = [...AGENT_HOOK_WRITE_TARGETS, 'other'] as const
export const agentHookTelemetryAgentSchema = lazyZodSchema(() =>
  z.enum(AGENT_HOOK_TELEMETRY_AGENTS)
)
export type AgentHookTelemetryAgent = z.infer<typeof agentHookTelemetryAgentSchema>

export const agentHookFirstStartSchema = lazyZodSchema(() =>
  z
    .object({
      result: z.enum(['new', 'existing', 'unknown']),
      reason: z.enum([
        'clean',
        'orca_trace',
        'hooks_found',
        'unreadable',
        'timeout',
        'trace_unknown'
      ])
    })
    .strict()
)
export type AgentHookFirstStartProps = z.infer<typeof agentHookFirstStartSchema>

export const agentHookSetupEndedSchema = lazyZodSchema(() =>
  z
    .object({
      outcome: z.enum(['completed', 'dismissed']),
      surface: agentHookSurfaceSchema,
      hooks: z.enum(['on', 'off', 'undecided'])
    })
    .strict()
)
export type AgentHookSetupEndedProps = z.infer<typeof agentHookSetupEndedSchema>

export const agentHookFirstHeardSchema = lazyZodSchema(() =>
  z
    .object({
      agent: agentHookTelemetryAgentSchema,
      host: agentHookFirstHeardHostSchema,
      hook_profile: agentHookProfileSchema,
      first_run: z.enum(['yes', 'no', 'unknown'])
    })
    .strict()
)
export type AgentHookFirstHeardProps = z.infer<typeof agentHookFirstHeardSchema>

export const agentHookEventSchemas = {
  agent_hook_first_start: agentHookFirstStartSchema,
  agent_hook_setup_ended: agentHookSetupEndedSchema,
  agent_hook_first_heard: agentHookFirstHeardSchema
} as const
