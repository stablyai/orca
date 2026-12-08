import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const knowledgeMaintenanceInputSchema = lazyZodSchema(() =>
  z.strictObject({
    cron: z.string().min(1).max(200),
    timezone: z.string().min(1).max(100),
    botIds: z.array(z.string().min(1).max(200)),
    now: z.number().int().nonnegative(),
    bootedAt: z.number().int().nonnegative()
  })
)
export type KnowledgeMaintenanceInput = z.infer<typeof knowledgeMaintenanceInputSchema>
export const knowledgeMaintenanceResponseSchema = lazyZodSchema(() =>
  z.strictObject({
    state: z.enum(['unconfigured', 'invalid', 'waiting', 'running', 'completed', 'busy']),
    nextSlot: z.number().int().nonnegative().nullable(),
    wakeAt: z.number().int().nonnegative(),
    warning: z.string().max(1000).optional()
  })
)
export type KnowledgeMaintenanceResponse = z.infer<typeof knowledgeMaintenanceResponseSchema>
