import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { z } from 'zod'

export const knowledgeAccessStampSchema = lazyZodSchema(() =>
  z.strictObject({
    vaultId: z.uuid(),
    revision: z.number().int().positive(),
    grant: z.enum(['read', 'read-and-save']).nullable()
  })
)
export type KnowledgeAccessStamp = z.infer<typeof knowledgeAccessStampSchema>
