// A failed gateway answer in the client's terms: the server's C1 code and words (cleaned for
// display), plus the gateway's own hints (which key scope is missing, or that this is desktop-only).
import * as z from 'zod'
import { CloudBotsErrorBody } from '../cloud-bots/cloud-bots-errors'

/** Where a failure came from: the server's C1 code, or one of the client's own. */
export type CloudBotsGatewayFailure = {
  code: string
  /** The HTTP status, or null when no answer arrived. */
  status: number | null
  message?: string
  retryable?: boolean
  retryAfterMs?: number
  /** The API key scope the gateway asked for (`bots:read` or `bots:write`). */
  scope?: string
  /** The gateway refused: this is done in the Orca desktop app. */
  desktopOnly?: boolean
}

// Control, zero-width and bidi characters become spaces so a server message can't reshape where it
// is shown. Explicit ranges rather than \p{Cc}/\p{Cf}: the phone's engine runs this file too.
const UNSAFE_TEXT =
  // oxlint-disable-next-line no-control-regex -- matching control characters is the point
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\s]+/g

function cleanMessage(text: string): string | undefined {
  return text.replace(UNSAFE_TEXT, ' ').trim().slice(0, 500) || undefined
}

const GatewayRefusalExtras = z.looseObject({
  error: z.looseObject({ scope: z.string().optional(), desktopOnly: z.boolean().optional() })
})

export function failureFrom(status: number, body: unknown): CloudBotsGatewayFailure {
  const parsed = CloudBotsErrorBody.safeParse(body)
  if (!parsed.success) {
    return { code: status === 404 ? 'not_found' : 'unavailable', status }
  }
  const { code, message, retryable, retryAfterMs } = parsed.data.error
  const extras = GatewayRefusalExtras.safeParse(body)
  const cleaned = cleanMessage(message)
  const scope = extras.success ? extras.data.error.scope : undefined
  return {
    code,
    status,
    ...(cleaned ? { message: cleaned } : {}),
    ...(retryable === undefined ? {} : { retryable }),
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    ...(scope && /^bots:(read|write)$/.test(scope) ? { scope } : {}),
    ...(extras.success && extras.data.error.desktopOnly ? { desktopOnly: true } : {})
  }
}
