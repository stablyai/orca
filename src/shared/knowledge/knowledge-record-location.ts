import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const knowledgeOpenRecordSchema = lazyZodSchema(() =>
  z.strictObject({
    botId: z.string().min(1).max(200),
    id: z.string().min(1).max(200),
    expectedHash: z.string().regex(/^[a-f0-9]{16,64}$/),
    preview: z.boolean().default(true)
  })
)

export const knowledgeRecordLocationSchema = lazyZodSchema(() =>
  z.strictObject({ filePath: z.string().min(1).max(8192) })
)
