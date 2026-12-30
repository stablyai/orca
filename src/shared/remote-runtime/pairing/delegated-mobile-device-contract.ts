import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

// Why: a paired desktop relays each of its phones to this host as an ordinary phone device it owns.
export const DELEGATED_MOBILE_DEVICE_SYNC_METHOD = 'pairing.delegatedMobileDevice.sync'
// Why: a desktop relays phones only to a host advertising this (via MOBILE_RELAY_RUNTIME_CAPABILITIES).
export const DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY =
  'pairing.delegated-mobile-devices.v1' as const
// Why: older hosts' strict params refuse clientInstanceId; send it only to hosts advertising this.
export const DELEGATED_MOBILE_DEVICE_SYNC_ORIGIN_RUNTIME_CAPABILITY =
  'pairing.delegated-mobile-devices-origin.v1' as const
// Why: older hosts' strict params refuse `scope`; a desktop asks for runtime children only from hosts advertising this.
export const DELEGATED_RUNTIME_DEVICES_RUNTIME_CAPABILITY =
  'pairing.delegated-runtime-devices.v1' as const
// Why: an older server on an SSH host takes the sync but drops runtime children; one advertising this keeps them.
export const DELEGATED_RUNTIME_DEVICES_SSH_RUNTIME_CAPABILITY =
  'pairing.delegated-runtime-devices-ssh.v1' as const
export const DELEGATED_MOBILE_DEVICE_SYNC_MAX_PHONES = 32
export const DELEGATED_PHONE_NAME_MAX_CHARS = 128

const DelegatedPhoneSchema = lazyZodSchema(() =>
  z
    .object({
      phoneKey: z.string().min(1).max(128),
      name: z.string().min(1).max(DELEGATED_PHONE_NAME_MAX_CHARS),
      // A paired desktop/web client relayed to this host; absent means a phone.
      scope: z.literal('runtime').optional(),
      // A browser session of that client: the host marks its child so desktop-only gates refuse it.
      browser: z.literal(true).optional()
    })
    .strict()
)

export const DelegatedMobileDeviceSyncParamsSchema = lazyZodSchema(() =>
  z
    .object({
      phones: z
        .array(DelegatedPhoneSchema)
        .max(DELEGATED_MOBILE_DEVICE_SYNC_MAX_PHONES)
        .refine((phones) => new Set(phones.map((phone) => phone.phoneKey)).size === phones.length, {
          message: 'duplicate phoneKey'
        }),
      // The syncing desktop installation: only its phones are dropped, whichever row minted them.
      clientInstanceId: z.string().min(1).max(128).optional()
    })
    .strict()
)

export type DelegatedPhone = z.infer<typeof DelegatedPhoneSchema>
export type DelegatedMobileDeviceSyncResult = {
  devices: { phoneKey: string; deviceId: string; token: string }[]
}
