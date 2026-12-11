import * as z from 'zod'

export const SendRecordedResult = z.lazy(() =>
  z.object({
    recorded: z.boolean(),
    disposition: z
      .enum(['accepted', 'waiting', 'rejected', 'withdrawn', 'unknown', 'absent'])
      .optional()
  })
)
