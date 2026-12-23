import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** A ticket's workflow and where the ticket is in it, as its engine recorded it. */
export const QuiboTicketStepsSchema = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z.object({
      status: z.literal('ready'),
      steps: z.array(z.object({ name: z.string() })),
      /** The current step's index; the number of steps once all are finished. Null is unknown. */
      place: z.number().int().nonnegative().nullable(),
      /** What the engine wrote about its moves, oldest first. */
      moves: z.array(z.object({ at: z.string(), text: z.string() }))
    }),
    /** The computer does not have this call yet. */
    z.object({ status: z.literal('needs-update') }),
    z.object({ status: z.literal('unavailable') })
  ])
)

export type QuiboTicketSteps = z.infer<typeof QuiboTicketStepsSchema>
