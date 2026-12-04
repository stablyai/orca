import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const CancelUsageLimitContinueParams = lazyZodSchema(() =>
  z
    .object({
      sessionId: z.string().min(1),
      turnItemId: z.string().min(1),
      resetsAt: z.number().finite()
    })
    .strict()
)

/** Undo the person's cancel of this very cut, so the host schedules it again. Same fields. */
export const ResumeUsageLimitContinueParams = lazyZodSchema(() =>
  z
    .object({
      sessionId: z.string().min(1),
      turnItemId: z.string().min(1),
      resetsAt: z.number().finite()
    })
    .strict()
)
