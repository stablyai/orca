import { z } from 'zod'
import { MAX_TIMER_DELAY_MS } from '../../concurrency/timer-delay'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

// A quorum must fit in a single pointer page (ORCHESTRATION_DELIVERY_BATCH_LIMIT).
export const MAX_MAILBOX_WAKE_EVERY = 50

export const MailboxWakePolicySchema = lazyZodSchema(() =>
  z.strictObject({
    wakeEvery: z.number().int().min(2).max(MAX_MAILBOX_WAKE_EVERY),
    wakeDeadlineMs: z.number().int().min(1_000).max(MAX_TIMER_DELAY_MS)
  })
)
export type MailboxWakePolicy = z.infer<typeof MailboxWakePolicySchema>
