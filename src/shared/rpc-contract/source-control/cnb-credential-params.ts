import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const CnbSaveReviewTokenParams = lazyZodSchema(() =>
  z.strictObject({
    token: z
      .string()
      .trim()
      .max(4_096)
      .regex(/^[\x21-\x7e]+$/)
  })
)
