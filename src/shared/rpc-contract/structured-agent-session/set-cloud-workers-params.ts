import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const SetCloudWorkersParams = lazyZodSchema(() =>
  z.object({ sessionId: z.string().min(1), value: z.enum(['on', 'off']) }).strict()
)
