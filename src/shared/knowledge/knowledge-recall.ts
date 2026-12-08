import { lazyZodSchema } from '../schema/lazy-zod-schema'
import type { KnowledgeRecord } from './knowledge-record'
import { z } from 'zod'

const phrase = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .min(1)
    .max(100)
    .refine(
      (value) => !/[\r\n;|]/.test(value),
      'Recall phrases cannot contain newlines, semicolons or pipes'
    )
)
export const knowledgeRecallContentSchema = lazyZodSchema(() =>
  z.strictObject({
    summary: z.string().trim().min(1).max(500),
    triggers: z.array(phrase).max(20).default([]),
    importance: z.number().int().min(1).max(10).default(5),
    projects: z.array(z.string().min(1).max(256)).max(20).default([])
  })
)
export const knowledgeRecallSchema = lazyZodSchema(() =>
  knowledgeRecallContentSchema.extend({
    approved_by: z.literal('owner-private'),
    approved_at: z.string().datetime()
  })
)
export type KnowledgeRecall = z.infer<typeof knowledgeRecallSchema>
export const knowledgeRecallHitSchema = lazyZodSchema(() =>
  z.strictObject({
    id: z.string().min(1).max(200),
    summary: z.string().min(1).max(500),
    importance: z.number().int().min(1).max(10)
  })
)

export function approvedKnowledgeRecall(record: KnowledgeRecord): KnowledgeRecall | null {
  const parsed = knowledgeRecallSchema.safeParse(record.metadata.recall)
  if (
    !parsed.success ||
    record.metadata.scope.visibility !== 'private' ||
    (record.metadata.kind === 'claim' && record.metadata.assertion_origin !== 'user_belief')
  ) {
    return null
  }
  return parsed.data
}
