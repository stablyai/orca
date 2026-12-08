import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const knowledgeRelinkSchema = lazyZodSchema(() =>
  z.strictObject({
    dryRun: z.boolean().default(true),
    limit: z.number().int().min(1).max(500).default(500),
    cursor: z.string().min(1).max(4000).optional()
  })
)
export type KnowledgeRelinkInput = z.infer<typeof knowledgeRelinkSchema>
export type KnowledgeRelinkItem = {
  id: string
  state: 'linked' | 'would_link' | 'ambiguous' | 'no_subject'
  via?: 'page' | 'hint' | 'mention'
  subject?: string
  requestId?: string
}
export type KnowledgeRelinkResult = {
  dryRun: boolean
  resumed: number
  visited: number
  linked: number
  wouldLink: number
  ambiguous: number
  noSubject: number
  items: KnowledgeRelinkItem[]
  itemsTruncated: boolean
  nextCursor: string | null
}
