import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { z } from 'zod'

export const knowledgeSourceRequestSchema = lazyZodSchema(() =>
  z.strictObject({
    root: z.string().min(1).max(4096),
    base: z.string().min(1).max(4096),
    path: z.string().min(1).max(4096),
    sha256: z.string().regex(/^[a-f0-9]{64}$/)
  })
)
export type KnowledgeSourceRequest = z.infer<typeof knowledgeSourceRequestSchema>
export const knowledgeSourceFrameSchema = lazyZodSchema(() =>
  z.discriminatedUnion('type', [
    z.strictObject({
      type: z.literal('ready'),
      size: z.number().int().nonnegative(),
      filename: z.string().min(1).max(200)
    }),
    z.strictObject({
      type: z.literal('chunk'),
      offset: z.number().int().nonnegative(),
      bytesBase64: z.string().min(1).max(65536)
    }),
    z.strictObject({ type: z.literal('done') }),
    z.strictObject({ type: z.literal('error'), message: z.string().max(4096) })
  ])
)
export type KnowledgeSourceFrame = z.infer<typeof knowledgeSourceFrameSchema>
