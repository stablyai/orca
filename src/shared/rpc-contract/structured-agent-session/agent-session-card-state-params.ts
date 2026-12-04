import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

// A chat's native card edits, saved on the chat's own host so every device and restart sees them.

const SurfaceId = z.string().min(1).max(256)

/** The surfaces a client shows: a page of them, so a reply stays far under any relay's frame cap. */
export const ReadCardStatesParams = lazyZodSchema(() =>
  z.object({ sessionId: z.string().min(1), surfaceIds: z.array(SurfaceId).max(100) }).strict()
)

export const WriteCardStateParams = lazyZodSchema(() =>
  z
    .object({
      sessionId: z.string().min(1),
      surfaceId: SurfaceId,
      /** The reply that made the surface; the edits go when it does (rewind, delete). */
      itemId: z.string().min(1).max(512),
      /** How many of the agent's messages built the surface when this edit was made. */
      base: z.number().int().min(1).max(100_000),
      dataModel: z
        .record(z.string(), z.unknown())
        .refine((value) => JSON.stringify(value).length <= 16 * 1024, 'Card state is over 16 KB'),
      /** JSON Pointers this edit wrote; merged field by field into another device's edits. */
      changed: z.array(z.string().max(512)).max(64)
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
