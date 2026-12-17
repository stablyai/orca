import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

// Any params stay accepted, as when status.get declared none; `probe` asks for liveness and `view` for a projection.
export const StatusGetParams = lazyZodSchema(() =>
  z.preprocess(
    (params) =>
      typeof params === 'object' && params !== null && !Array.isArray(params) ? params : {},
    z.object({ probe: z.unknown().optional(), view: z.unknown().optional() })
  )
)
