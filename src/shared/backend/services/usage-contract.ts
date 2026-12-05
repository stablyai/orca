import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { UsageCallParams } from '../backend-service-contract'
import type { BackendServiceContract } from '../backend-service-registry'

const UnknownResultSchema = lazyZodSchema(() => z.unknown())

export const usageServiceContract = {
  service: 'usage',
  methods: {
    public: {
      params: UsageCallParams,
      result: UnknownResultSchema
    }
  }
} as const satisfies BackendServiceContract<'usage'>
