import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { ClientWriteId, requiredString } from '../rpc-param-primitives'

export const ClientWriteAnswer = lazyZodSchema(() =>
  z.object({
    method: requiredString('Missing method'),
    clientWriteId: ClientWriteId
  })
)
