import { z } from 'zod'

export const UpdaterFenceOperationParams = z.object({
  operationId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
})

export const UpdaterCheckParams = z.object({
  includePrerelease: z.boolean().optional(),
  includePerfPrerelease: z.boolean().optional(),
  ignoreUpdateDelay: z.boolean().optional()
})
