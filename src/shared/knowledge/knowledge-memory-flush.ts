import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { z } from 'zod'

export const knowledgeMemoryFlushSchema = lazyZodSchema(() =>
  z.strictObject({
    flushId: z.uuid()
  })
)
export type KnowledgeMemoryFlush = z.infer<typeof knowledgeMemoryFlushSchema>

export function parseKnowledgeMemoryFlush(
  value: string | null | undefined
): KnowledgeMemoryFlush | null {
  return value == null ? null : knowledgeMemoryFlushSchema.parse(JSON.parse(value))
}
