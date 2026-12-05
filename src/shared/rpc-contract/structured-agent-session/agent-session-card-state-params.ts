import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

// A chat's native card edits, saved on the chat's own host so every device and restart sees them.

const SurfaceId = lazyZodSchema(() => z.string().min(1).max(256))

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
      /** The reply holding the last agent message `base` counts; the edits go if a rewind removes it. */
      atItemId: z.string().min(1).max(512),
      /** How many of the agent's messages built the surface when this edit was made. */
      base: z.number().int().min(1).max(100_000),
      /** The values this edit wrote, by JSON Pointer; the host merges them into what it has. */
      patches: z
        .record(z.string().max(512), z.unknown())
        .refine((value) => Object.keys(value).length <= 64, 'Too many edited fields')
        .refine((value) => JSON.stringify(value).length <= 16 * 1024, 'Card edits are over 16 KB')
    })
    .strict()
)

export type AgentSessionCardState = {
  surfaceId: string
  base: number
  /** The reply holding the last agent message `base` counts. */
  atItemId: string
  patches: Record<string, unknown>
}

export type AgentSessionReadCardStatesResult =
  | { ok: true; states: AgentSessionCardState[] }
  | { ok: false; error: 'session_not_found' }

/** `saved: false` names why nothing was stored: the card moved on past the edit, the merged edits
 *  are over the size cap, or the card's reply left the chat. */
export type AgentSessionWriteCardStateResult =
  | { ok: true; saved: true }
  | { ok: true; saved: false; refused: 'stale' | 'too-large' | 'gone' }
  | { ok: false; error: 'session_not_found' }
