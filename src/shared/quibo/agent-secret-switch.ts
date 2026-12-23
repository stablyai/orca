import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** Whether Quibo keeps an organisation's credentials away from its agents and uses them itself. */
export const QuiboAgentSecretSwitchSchema = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z.object({
      status: z.literal('ready'),
      enabled: z.boolean(),
      /** Why the last change was not made. */
      problem: z.string().optional()
    }),
    /** The engine or the computer does not have this setting yet. */
    z.object({ status: z.literal('needs-update'), part: z.enum(['engine', 'computer']) }),
    z.object({ status: z.literal('unavailable'), error: z.string() })
  ])
)

export type QuiboAgentSecretSwitch = z.infer<typeof QuiboAgentSecretSwitchSchema>
