import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const WorktreeAdopt = lazyZodSchema(() =>
  z.object({
    path: z.string().min(1),
    parentWorktree: z.string().min(1),
    /** The launcher the CLI was invoked as, for the commands Orca's refusals suggest. */
    cliCommand: z.enum(['orca', 'orca-dev', 'orca-ide']).optional()
  })
)
