import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

// A chat's native card edits, saved on the chat's own host so every device and restart sees them.

export const ReadCardStatesParams = lazyZodSchema(() =>
  z.object({ sessionId: z.string().min(1) }).strict()
)

export const WriteCardStateParams = lazyZodSchema(() =>
  z
    .object({
      sessionId: z.string().min(1),
      surfaceId: z.string().min(1).max(256),
      /** The reply that made the surface; the edits go when it does (rewind, delete). */
      itemId: z.string().min(1).max(512),
      /** How many of the agent's messages built the surface when this edit was made. */
      base: z.number().int().min(1).max(100_000),
      dataModel: z
        .record(z.string(), z.unknown())
        .refine((value) => JSON.stringify(value).length <= 64 * 1024, 'Card state is over 64 KB')
    })
    .strict()
)

export type AgentSessionCardState = {
  surfaceId: string
  base: number
  dataModel: Record<string, unknown>
}

export type AgentSessionReadCardStatesResult =
  | { ok: true; states: AgentSessionCardState[] }
  | { ok: false; error: 'session_not_found' }
