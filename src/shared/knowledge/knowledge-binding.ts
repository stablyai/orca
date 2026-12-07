import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { z } from 'zod'

export const knowledgeBindingSchema = lazyZodSchema(() =>
  z.strictObject({
    botId: z.string().min(1).max(200),
    vaultId: z.uuid(),
    folder: z.string().min(1).max(4096),
    state: z.enum(['provisioning', 'ready', 'unavailable']),
    revision: z.number().int().positive(),
    writesEnabled: z.boolean()
  })
)
export type KnowledgeBinding = z.infer<typeof knowledgeBindingSchema>

export const knowledgeConfigureSchema = lazyZodSchema(() =>
  z.strictObject({
    botId: z.string().min(1).max(200),
    folder: z.string().min(1).max(4096),
    expectedRevision: z.number().int().positive().nullable(),
    create: z.boolean(),
    writesEnabled: z.boolean(),
    requestId: z.uuid()
  })
)
export type KnowledgeConfigureInput = z.infer<typeof knowledgeConfigureSchema>
