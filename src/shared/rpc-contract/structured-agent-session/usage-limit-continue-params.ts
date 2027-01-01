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

export const ListUsageLimitContinuesParams = lazyZodSchema(() =>
  z.object({ bot: z.string().min(1).optional() }).strict()
)

export type UsageLimitContinueCancelOutcome = 'cancelled' | 'not_scheduled'

export type UsageLimitContinueEntry = {
  sessionId: string
  orcaSessionId: string
  agent: string
  title: string | null
  bot?: string
  workspace?: string
  continuesAt: number
  resetsAt: number
  turnItemId: string
}

export type ListUsageLimitContinuesResult = {
  continues: UsageLimitContinueEntry[]
  incomplete?: true
}
