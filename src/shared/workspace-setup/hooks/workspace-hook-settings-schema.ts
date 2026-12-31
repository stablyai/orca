import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { SETUP_AGENT_STARTUP_POLICIES } from '../orca-yaml-hook-types'

export const SETUP_TRUST_POLICIES = ['always', 'per-version'] as const
export const SETUP_RUN_POLICIES = ['ask', 'run-by-default', 'skip-by-default'] as const
export const HOOK_COMMAND_SOURCE_POLICIES = ['shared-only', 'local-only', 'run-both'] as const

const policyFields = () => ({
  setupTrustPolicy: z.enum(SETUP_TRUST_POLICIES).optional(),
  setupRunPolicy: z.enum(SETUP_RUN_POLICIES).optional(),
  setupAgentStartupPolicy: z.enum(SETUP_AGENT_STARTUP_POLICIES).optional(),
  commandSourcePolicy: z.enum(HOOK_COMMAND_SOURCE_POLICIES).optional()
})

export const hookSettingsChangeFields = () => ({
  ...policyFields(),
  setupScript: z.string().optional(),
  archiveScript: z.string().optional()
})

export const ImportedSetupSchema = lazyZodSchema(() =>
  z.object({
    setup: z.string(),
    archive: z.string().optional(),
    devcontainerCommands: z.array(z.string()).optional(),
    hasSharedHooks: z.boolean()
  })
)

export const WorkspaceHookSettingsSchema = lazyZodSchema(() =>
  z.object({
    mode: z.enum(['auto', 'override']),
    ...policyFields(),
    scripts: z.object({
      setup: z.string(),
      devcontainerCommands: z.array(z.string()).optional(),
      archive: z.string()
    })
  })
)
