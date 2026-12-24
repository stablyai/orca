import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** Whether the computer of this organisation's engine takes tickets for agents. */
export const QuiboRunAgentsSwitchSchema = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z.object({
      status: z.literal('ready'),
      enabled: z.boolean(),
      /** Agents that still finish their step after it was turned off. */
      finishing: z.number(),
      /** Why the last change was not made. */
      problem: z.string().optional()
    }),
    /** The engine or the computer does not have this setting yet. */
    z.object({ status: z.literal('needs-update'), part: z.enum(['engine', 'computer']) }),
    z.object({ status: z.literal('unavailable'), error: z.string() })
  ])
)

export type QuiboRunAgentsSwitch = z.infer<typeof QuiboRunAgentsSwitchSchema>
