import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { ClientWriteId, requiredString } from '../rpc-param-primitives'

/** In the error data of `clientWrite.answer` when the write itself was refused; any other error says nothing about it. */
export const CLIENT_WRITE_REFUSED = 'clientWriteRefused'

export const ClientWriteAnswer = lazyZodSchema(() =>
  z.object({
    method: requiredString('Missing method'),
    clientWriteId: ClientWriteId
  })
)
