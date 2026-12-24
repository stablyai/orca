import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** What agents and people wrote on a ticket, such as an agent's report or its question. */
export const QuiboTicketCommentsSchema = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z.object({
      status: z.literal('ready'),
      /** Oldest first. */
      comments: z.array(z.object({ id: z.string(), at: z.string(), text: z.string() }))
    }),
    /** The computer does not have this call yet. */
    z.object({ status: z.literal('needs-update') }),
    z.object({ status: z.literal('unavailable') })
  ])
)

export type QuiboTicketComments = z.infer<typeof QuiboTicketCommentsSchema>
