import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { SETUP_AGENT_STARTUP_POLICIES } from '../orca-yaml-hook-types'

export const WorkspaceHookSettingsSchema = lazyZodSchema(() =>
  z.object({
    mode: z.enum(['auto', 'override']),
    setupRunPolicy: z.enum(['ask', 'run-by-default', 'skip-by-default']).optional(),
    setupAgentStartupPolicy: z.enum(SETUP_AGENT_STARTUP_POLICIES).optional(),
    commandSourcePolicy: z.enum(['shared-only', 'local-only', 'run-both']).optional(),
    scripts: z.object({
      setup: z.string(),
      devcontainerCommands: z.array(z.string()).optional(),
      archive: z.string()
    })
  })
)
