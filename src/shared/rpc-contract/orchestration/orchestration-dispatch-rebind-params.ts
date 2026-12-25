import { z } from 'zod'
import { requiredString } from '../rpc-param-primitives'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const DispatchRebindParams = lazyZodSchema(() =>
  z.object({
    dispatch: requiredString('Missing --dispatch'),
    to: requiredString('Missing --to')
  })
)
