import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { requiredString } from '../rpc-param-primitives'

export const SpaceReclaimScanParams = lazyZodSchema(() =>
  z.object({
    idleDays: z.number().int().min(1).max(365).optional()
  })
)

export const SpaceReclaimApplyParams = lazyZodSchema(() =>
  z.object({
    scanId: requiredString('Missing scan id'),
    candidateId: requiredString('Missing candidate id')
  })
)
