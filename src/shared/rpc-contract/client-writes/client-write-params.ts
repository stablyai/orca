import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { ClientWriteId, OptionalString, requiredString } from '../rpc-param-primitives'

export const ClientWriteAnswer = lazyZodSchema(() =>
  z.object({
    method: requiredString('Missing method'),
    clientWriteId: ClientWriteId,
    /** The write's own repo, so a client that routes by repo asks the host that ran it. */
    repo: OptionalString
  })
)
