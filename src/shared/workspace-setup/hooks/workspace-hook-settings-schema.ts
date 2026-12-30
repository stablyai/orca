import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { SETUP_AGENT_STARTUP_POLICIES } from '../orca-yaml-hook-types'

const policyFields = () => ({
  setupRunPolicy: z.enum(['ask', 'run-by-default', 'skip-by-default']).optional(),
  setupAgentStartupPolicy: z.enum(SETUP_AGENT_STARTUP_POLICIES).optional(),
  commandSourcePolicy: z.enum(['shared-only', 'local-only', 'run-both']).optional()
})

export const hookSettingsChangeFields = () => ({
  ...policyFields(),
  setupScript: z.string().optional(),
  archiveScript: z.string().optional()
})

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
