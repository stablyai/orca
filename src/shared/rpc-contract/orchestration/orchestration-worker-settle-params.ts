import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalString, requiredString } from '../rpc-param-primitives'

export const WorkerSettleParams = lazyZodSchema(() =>
  z.object({
    dispatch: requiredString('Missing --dispatch'),
    outcome: z.enum(['succeeded', 'failed']),
    result: requiredString('Missing --result'),
    from: OptionalString
  })
)
