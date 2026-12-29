import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { requiredString } from '../rpc-param-primitives'

/** A saved WSL host's environment id. */
export const WslHostReconnectParams = lazyZodSchema(() =>
  z.object({
    environmentId: requiredString('Missing environment id')
  })
)
