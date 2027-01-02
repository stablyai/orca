import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { requiredString } from '../rpc-param-primitives'

/** Every Azure DevOps agent call names the registered repo whose remote picks the project. */
export const AzureDevOpsRepo = lazyZodSchema(() =>
  z.object({
    repo: requiredString('Missing repo selector')
  })
)
