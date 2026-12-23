import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const CodexHomeContextSchema = lazyZodSchema(() =>
  z
    .strictObject({
      model: z.string().trim().min(1).max(256),
      window: z.number().int().min(32768).max(2000000),
      compact: z.number().int().min(16384).optional()
    })
    .refine(({ window, compact }) => compact === undefined || compact < window, {
      path: ['compact']
    })
)

export type CodexHomeContext = z.infer<typeof CodexHomeContextSchema>
