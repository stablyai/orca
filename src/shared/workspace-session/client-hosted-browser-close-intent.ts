import { z } from 'zod'

/** Persist unacknowledged client-hosted closes and replay browser.tabClose on reconnect, preventing runtime restoration of tabs closed while unreachable. Uses existing wire state. */
export type ClientHostedBrowserCloseIntent = {
  browserPageId: string
  worktreeId: string
  /** When the user closed it; the only input to the give-up bound. */
  closedAt: number
  /** The environment's pairing at the close; a re-paired host must never receive it. */
  pairingRevision?: number
  /** Digest of the host's persistent E2EE key at the close; the only cross-start owner proof. */
  hostKeyFingerprint?: string
}

export const MAX_CLIENT_HOSTED_BROWSER_CLOSE_INTENTS = 256

/** Expire unreplayable closes after a month of possible reconnects; the client can no longer explain retained runtime rows. */
export const CLIENT_HOSTED_BROWSER_CLOSE_INTENT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

export const clientHostedBrowserCloseIntentSchema: z.ZodType<ClientHostedBrowserCloseIntent> =
  z.object({
    browserPageId: z.string().min(1).max(256),
    worktreeId: z.string().min(1).max(1024),
    closedAt: z.number().int().nonnegative(),
    pairingRevision: z.number().int().nonnegative().optional(),
    hostKeyFingerprint: z.string().min(1).max(128).optional()
  })
