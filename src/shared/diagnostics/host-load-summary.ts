import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** `host.load`: how busy the answering machine is, cheap enough to ask every paired server at once. */
export const HostLoadSummary = lazyZodSchema(() => {
  const byteCount = z.number().nonnegative()
  const count = z.number().int().nonnegative()
  return z.object({
    /** Epoch ms on the answering host. */
    collectedAt: z.number().nonnegative(),
    platform: z.custom<NodeJS.Platform>((value) => typeof value === 'string' && value.length > 0),
    memory: z.object({ totalBytes: byteCount, availableBytes: byteCount }),
    cpu: z.object({
      coreCount: z.number().int().positive(),
      /** Share of all cores busy over sampleMs; null when the OS gave no usable times. */
      busyRatio: z.number().min(0).max(1).nullable(),
      sampleMs: z.number().positive(),
      /** Null on win32, where Node reports no load average. */
      loadAverage1m: z.number().nonnegative().nullable()
    }),
    /** This machine's agents as `agent.list` lists them; working is those in the working state. */
    agents: z.object({ live: count, working: count })
  })
})
export type HostLoadSummary = z.infer<typeof HostLoadSummary>
