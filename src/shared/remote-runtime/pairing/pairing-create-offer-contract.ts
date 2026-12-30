import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { MobilePairingConnectionMode } from './mobile-pairing-connection-mode'
import type { MobileRelayMintFailure } from '../relay/mobile-relay-mint-failure'

export const PAIRING_CREATE_OFFER_METHOD = 'pairing.createOffer'

// Under a minute an offer can lapse before it is pasted; past a week it is a standing credential.
export const PAIRING_OFFER_MIN_LIFETIME_MS = 60_000
export const PAIRING_OFFER_MAX_LIFETIME_MS = 7 * 24 * 60 * 60_000

export const PairingCreateOfferParamsSchema = lazyZodSchema(() =>
  z
    .object({
      scope: z.enum(['mobile', 'runtime']),
      address: z.string().min(1).max(512).optional(),
      relay: z.boolean().optional(),
      grantDesktopControl: z.boolean().optional(),
      rotate: z.boolean().optional(),
      /** How long the offer may wait for its first client; absent never expires. An older host
       *  refuses the unknown field, so a link is never minted without the lifetime asked for. */
      expiresInMs: z
        .number()
        .int()
        .min(PAIRING_OFFER_MIN_LIFETIME_MS)
        .max(PAIRING_OFFER_MAX_LIFETIME_MS)
        .optional(),
      /** The terminal `orca pair` ran in; one a paired client opened tags the offer with that client. */
      callerTerminalHandle: z.string().min(1).max(256).optional()
    })
    .strict()
    .refine((params) => params.scope === 'mobile' || params.relay !== true, {
      message: 'relay applies only to mobile pairing'
    })
    .refine((params) => params.scope === 'runtime' || params.grantDesktopControl !== true, {
      message: 'desktop control can be granted only to a runtime client'
    })
)

export type PairingCreateOfferParams = z.infer<typeof PairingCreateOfferParamsSchema>

export type PairingCreateOfferResult =
  | {
      available: true
      scope: 'mobile' | 'runtime'
      pairingUrl: string
      /** Null when only Relay can reach this host. */
      endpoint: string | null
      deviceId: string
      webClientUrl: string | null
      connectionMode: MobilePairingConnectionMode | null
      /** Terminal QR text for mobile offers; runtime clients paste the URL. */
      qr: string | null
      /** When the offer lapses if no client has used it; null never. Older hosts omit it. */
      offerExpiresAt?: number | null
    }
  | {
      available: false
      reason: string
      guidance: string
      /** Why Orca Relay could not mint the invite, e.g. `relay_control_closed_4409`. */
      relayFailure?: MobileRelayMintFailure
    }
