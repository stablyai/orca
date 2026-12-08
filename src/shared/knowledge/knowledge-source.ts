import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import type { KnowledgePublicationReceipt } from './knowledge-publication'

export const knowledgeSourceSchema = lazyZodSchema(() =>
  z.strictObject({
    provider: z.string().trim().min(1).max(100),
    key: z.string().trim().min(1).max(1000),
    sha256: z.string().regex(/^[a-f0-9]{64}$/)
  })
)
export type KnowledgeSource = z.infer<typeof knowledgeSourceSchema>
export type KnowledgeSourceCheck = {
  state: 'missing' | 'unchanged' | 'changed'
  receipt: KnowledgePublicationReceipt | null
}
