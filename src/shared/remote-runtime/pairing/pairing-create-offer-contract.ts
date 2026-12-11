import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { MobilePairingConnectionMode } from './mobile-pairing-connection-mode'
import type { MobileRelayMintFailure } from '../relay/mobile-relay-mint-failure'

export const PAIRING_CREATE_OFFER_METHOD = 'pairing.createOffer'

export const PairingCreateOfferParamsSchema = lazyZodSchema(() =>
  z
    .object({
      scope: z.enum(['mobile', 'runtime']),
      address: z.string().min(1).max(512).optional(),
      relay: z.boolean().optional(),
      grantDesktopControl: z.boolean().optional(),
      rotate: z.boolean().optional(),
      /** Repo ids an access link reaches; absent gives full access, as before project sharing. */
      projects: z.array(z.string().min(1).max(256)).max(1000).optional(),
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
    .refine((params) => params.projects === undefined || params.scope === 'runtime', {
      message: 'projects apply only to an access link, not a phone'
    })
    .refine((params) => params.projects === undefined || params.grantDesktopControl !== true, {
      message: 'an access link limited to projects cannot be granted desktop control'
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
    }
  | {
      available: false
      reason: string
      guidance: string
      /** Why Orca Relay could not mint the invite, e.g. `relay_control_closed_4409`. */
      relayFailure?: MobileRelayMintFailure
    }
