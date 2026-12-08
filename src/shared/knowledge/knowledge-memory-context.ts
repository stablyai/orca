import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { knowledgeRecallHitSchema } from './knowledge-recall'
import { z } from 'zod'

export const knowledgeMemoryContextInputSchema = lazyZodSchema(() =>
  z.strictObject({
    at: z.number().int().nonnegative(),
    includeIndex: z.boolean(),
    contextKey: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    inheritIndexContextKey: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    message: z.string().max(100000).default(''),
    projectKeys: z.array(z.string().min(1).max(256)).max(20).default([]),
    recallLimit: z.number().int().min(1).max(200).default(48)
  })
)
export type KnowledgeMemoryContextInput = z.input<typeof knowledgeMemoryContextInputSchema>
export const knowledgeMemoryContextSchema = lazyZodSchema(() =>
  z.strictObject({
    available: z.boolean(),
    writesEnabled: z.boolean(),
    privateAccess: z.boolean(),
    index: z.string().max(4000),
    recalls: z.array(knowledgeRecallHitSchema).max(200)
  })
)

export const knowledgeContextTextSchema = lazyZodSchema(() =>
  z.strictObject({
    text: z.string().max(2_000_000),
    writesEnabled: z.boolean(),
    indexKey: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional()
  })
)
export type KnowledgeContextText = z.infer<typeof knowledgeContextTextSchema>
