import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { DeviceScope } from '../session-graph/runtime-session-contracts'

export const PAIRING_LIST_DEVICES_METHOD = 'pairing.listDevices'
export const PAIRING_REVOKE_DEVICE_METHOD = 'pairing.revokeDevice'

export const PairingRevokeDeviceParamsSchema = lazyZodSchema(() =>
  z.object({ deviceId: z.string().min(1).max(256) }).strict()
)

export type PairingDeviceSummary = {
  deviceId: string
  name: string
  scope: DeviceScope
  pairedAt: number
  lastSeenAt: number | null
  /** A phone signed in to this host's Orca account: revoking it signs it out of Orca too. */
  signedIn?: true
}

export type PairingListDevicesResult = { devices: PairingDeviceSummary[] }
export type PairingRevokeDeviceResult = { status: 'revoked' | 'not_found' | 'cleanup_failed' }
