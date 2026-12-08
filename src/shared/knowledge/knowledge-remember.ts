import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { z } from 'zod'

export const knowledgeRememberSchema = lazyZodSchema(() =>
  z.strictObject({
    requestId: z.uuid().optional(),
    attribution: z.string().min(1).max(1000),
    excerpt: z
      .string()
      .min(1)
      .refine(
        (value) => new TextEncoder().encode(value).byteLength <= 16 * 1024,
        'Remember excerpts must be at most 16 KiB'
      ),
    items: z
      .array(
        z.strictObject({
          text: z.string().min(1).max(4000),
          kind: z.enum(['fact', 'preference', 'decision', 'commitment', 'event', 'belief']),
          origin: z.enum(['source', 'user_belief']),
          subject: z.string().min(1).max(200).optional(),
          about: z.string().min(1).max(1000).optional(),
          infer_subject: z.boolean().default(true),
          occurred_at: z.string().max(100).optional(),
          due_at: z.string().max(100).optional(),
          owner: z.string().min(1).max(200).optional()
        })
      )
      .min(1)
      .max(20)
  })
)
export type KnowledgeRememberInput = z.infer<typeof knowledgeRememberSchema>
