import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const WorkspaceCleanupProfileStorageStartParams = lazyZodSchema(() =>
  z.object({ refresh: z.boolean().optional() }).strict().default({})
)

export const WorkspaceCleanupTemporaryParams = lazyZodSchema(() =>
  z
    .object({ discardGeneratedOutputs: z.boolean().optional().default(false) })
    .strict()
    .default({ discardGeneratedOutputs: false })
)
