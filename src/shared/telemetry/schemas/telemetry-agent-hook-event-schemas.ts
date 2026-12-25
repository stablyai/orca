import { z } from 'zod'
import { AGENT_HOOK_WRITE_TARGETS } from '../../agent-hook-listener/configuration/agent-hook-consent'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const agentHookProfileSchema = lazyZodSchema(() => z.enum(['new', 'not_new']))
export const agentHookStateSchema = lazyZodSchema(() => z.enum(['on', 'off', 'waiting']))
export const agentHookSurfaceSchema = lazyZodSchema(() => z.enum(['terminal', 'chat']))
export const agentHookStartHostSchema = lazyZodSchema(() => z.enum(['local', 'ssh', 'wsl']))
export const agentHookSetupSchema = lazyZodSchema(() =>
  z.enum([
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
  ])
)

export const agentHookSetupEndedSchema = lazyZodSchema(() =>
  z
    .object({
      outcome: z.enum(['completed', 'dismissed']),
      surface: agentHookSurfaceSchema,
      hooks: z.enum(['on', 'off', 'undecided']),
      check: z.enum(['new', 'existing', 'unknown', 'pending']),
      check_reason: z
        .enum(['clean', 'orca_trace', 'hooks_found', 'unreadable', 'timeout', 'trace_unknown'])
        .optional()
    })
    .strict()
)

export const agentHookFirstHeardSchema = lazyZodSchema(() =>
  z
    .object({
      agent: z.enum([...AGENT_HOOK_WRITE_TARGETS, 'other']),
      host: z.enum(['local', 'wsl']),
      hook_profile: agentHookProfileSchema,
      first_run: z.enum(['yes', 'no', 'unknown'])
    })
    .strict()
)

export const agentHookFailedSchema = lazyZodSchema(() =>
  z
    .object({
      step: z.enum(['save', 'setup', 'remove']),
      agent: z.enum([...AGENT_HOOK_WRITE_TARGETS, 'none']),
      reason: z.enum([
        'permission',
        'disk_full',
        'not_found',
        'invalid_file',
        'changed_meanwhile',
        'timeout',
        'unknown'
      ])
    })
    .strict()
)

export const agentHookEventSchemas = {
  agent_hook_setup_ended: agentHookSetupEndedSchema,
  agent_hook_first_heard: agentHookFirstHeardSchema,
  agent_hook_failed: agentHookFailedSchema
} as const
