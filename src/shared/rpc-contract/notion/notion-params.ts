import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { requiredString } from '../rpc-param-primitives'

export const Connect = lazyZodSchema(() =>
  z.object({
    token: requiredString('Integration token is required')
  })
)

export const GetDataSourceSchema = lazyZodSchema(() =>
  z.object({
    dataSourceId: requiredString('Database id is required')
  })
)

// The mapping store validates the mapping body itself.
export const SetTaskMapping = lazyZodSchema(() =>
  z.object({
    repoId: requiredString('Repo id is required').nullable(),
    mapping: z.unknown()
  })
)
