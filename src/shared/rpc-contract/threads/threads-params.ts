import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const ThreadsListParams = lazyZodSchema(() =>
  z.object({ revision: z.string().max(256).optional() })
)
