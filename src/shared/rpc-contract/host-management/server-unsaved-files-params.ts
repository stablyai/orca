import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { requiredString } from '../rpc-param-primitives'

export const ServerUnsavedFilesParams = lazyZodSchema(() =>
  z.object({
    environmentId: requiredString('Missing environment id')
  })
)
