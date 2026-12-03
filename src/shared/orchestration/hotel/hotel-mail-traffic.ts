// Live-only orchestration mail as the Hotel shows it: only mail a host stored after the stream opened.
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** What the Hotel may read of one message; the full record stays in the host's mailbox. */
export const HOTEL_MAIL_SUBJECT_MAX_CHARS = 200
export const HOTEL_MAIL_BODY_MAX_CHARS = 4000

const HotelMailParty = lazyZodSchema(() =>
  z.object({
    /** The mailbox address as stored, e.g. `orca_session_id:<id>`, a terminal handle or `dispatch:<id>`. */
    address: z.string(),
    /** Where the storing host located the party; absent when it did not find one. */
    location: z
      .discriminatedUnion('kind', [
        z.object({ kind: z.literal('chat'), sessionId: z.string(), worktreeId: z.string() }),
        z.object({
          kind: z.literal('terminal'),
          handle: z.string(),
          /** The pane the handle runs in on the storing host. */
          paneKey: z.string().optional()
        })
      ])
      .optional(),
    /** The storing host ran the party on another server, which alone knows where it is now. */
    elsewhere: z.literal(true).optional(),
    /** With `elsewhere`: the paired server the storing host knows it on (the storing host's own id
     *  for that server) and, when known, the handle that server issued it. */
    remote: z.object({ environmentId: z.string(), handle: z.string().optional() }).optional()
  })
)
export type HotelMailParty = z.infer<typeof HotelMailParty>

const HotelMailMessage = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    /** The host's mail order; later mail has a larger sequence. */
    sequence: z.number().int(),
    type: z.string(),
    from: HotelMailParty,
    to: HotelMailParty,
    subject: z.string(),
    body: z.string(),
    /** The body was cut to HOTEL_MAIL_BODY_MAX_CHARS. */
    truncated: z.literal(true).optional(),
    /** When the host stored it (ISO); stored is not delivered, read or acted on. */
    storedAt: z.string()
  })
)
export type HotelMailMessage = z.infer<typeof HotelMailMessage>

export const HotelMailTrafficFrame = lazyZodSchema(() =>
  z.discriminatedUnion('type', [
    /** The stream is watching; nothing stored before this frame is ever sent. */
    z.object({ type: z.literal('ready') }),
    z.object({ type: z.literal('message'), message: HotelMailMessage }),
    z.object({ type: z.literal('end') })
  ])
)
export type HotelMailTrafficFrame = z.infer<typeof HotelMailTrafficFrame>

export const HotelMailTrafficSubscribeParams = lazyZodSchema(() => z.object({}).strict())

/** Cut text to `max` characters, reporting whether it was cut. */
export function boundHotelMailText(text: string, max: number): { text: string; cut: boolean } {
  const chars = Array.from(text)
  return chars.length <= max
    ? { text, cut: false }
    : { text: `${chars.slice(0, max - 1).join('')}…`, cut: true }
}
