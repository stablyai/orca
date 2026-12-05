import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const ClientEventsSubscribeParams = lazyZodSchema(() =>
  z.object({
    // Only the desktop renderer opts in; main-process relays on the same socket cannot answer host requests.
    browserHostRequests: z.boolean().optional(),
    // Only the paired desktop plugin bridge requests hook events.
    agentToolHooks: z.boolean().optional()
  })
)

export const ClientEventsUnsubscribeParams = lazyZodSchema(() =>
  z.object({
    subscriptionId: z
      .unknown()
      .transform((value) => (typeof value === 'string' && value.length > 0 ? value : ''))
      .pipe(z.string().min(1, 'Missing subscriptionId'))
  })
)

export const ClaimLegacyJournalRetirementParams = lazyZodSchema(() =>
  z.strictObject({
    consumer: z.uuid(),
    notAccepting: z.union([z.literal(true), z.int().positive()]).optional(),
    result: z.strictObject({ receipt: z.uuid(), accepted: z.boolean() }).optional()
  })
)
