import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const terminalCount = lazyZodSchema(() => z.number().int().min(0).max(20))

/** What became of typing that waited while the desktop backend restarted. Counts terminals, never text. */
export const terminalInputAfterRestartSchema = lazyZodSchema(() =>
  z
    .object({
      outcome: z.enum(['delivered', 'partly_dropped', 'dropped']),
      terminals_delivered: terminalCount,
      terminals_dropped: terminalCount
    })
    .strict()
)

export type TerminalInputAfterRestartProps = z.infer<typeof terminalInputAfterRestartSchema>
