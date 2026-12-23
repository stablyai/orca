import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const QuiboCreateTicketResultSchema = lazyZodSchema(() =>
  z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), ticketId: z.string() }),
    z.object({
      ok: z.literal(false),
      error: z.string().optional(),
      /** The engine did not answer, so it may have added the ticket. */
      unconfirmed: z.boolean().optional()
    })
  ])
)

export type QuiboCreateTicketResult = z.infer<typeof QuiboCreateTicketResultSchema>
