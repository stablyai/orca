import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** Whether agents start on new tickets from Tasks by themselves, as the engine has it saved. */
export const QuiboAutoStartSchema = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z.object({ status: z.literal('ready'), enabled: z.boolean() }),
    /** The engine or the computer does not have this setting yet. */
    z.object({ status: z.literal('needs-update'), part: z.enum(['engine', 'computer']) }),
    z.object({ status: z.literal('unavailable'), error: z.string() })
  ])
)

export type QuiboAutoStart = z.infer<typeof QuiboAutoStartSchema>
