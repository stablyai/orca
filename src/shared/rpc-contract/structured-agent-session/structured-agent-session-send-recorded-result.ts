import * as z from 'zod'

export const SendRecordedResult = z.lazy(() =>
  z.object({
    recorded: z.boolean(),
    disposition: z
      .enum(['accepted', 'waiting', 'rejected', 'withdrawn', 'unknown', 'absent'])
      .optional(),
    // Older hosts returned a generic rejection for both Stop and delivery failure.
    cancelled: z.boolean().optional(),
    neverAdmitted: z.literal(true).optional()
  })
)

export type SendRecordedResult = z.infer<typeof SendRecordedResult>
