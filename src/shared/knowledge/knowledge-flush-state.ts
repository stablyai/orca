import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { z } from 'zod'
import { knowledgeDelegationSchema } from './knowledge-delegation'
import { knowledgeMemoryFlushSchema } from './knowledge-memory-flush'

export const knowledgeFlushStateSchema = lazyZodSchema(() =>
  knowledgeMemoryFlushSchema.extend({
    sessionId: z.string().min(1).max(200),
    commandMessageId: z.string().min(1).max(200),
    epoch: z.string().min(1).max(200),
    fence: z.number().int().nonnegative(),
    phase: z.enum(['prepared', 'finished']),
    source: knowledgeDelegationSchema.nullable()
  })
)
export type KnowledgeFlushState = z.infer<typeof knowledgeFlushStateSchema>
