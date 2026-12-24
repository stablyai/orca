import type { DeviceScope } from '../session-graph/runtime-session-contracts'

export type DesktopPairingConnectionSource = 'loopback' | 'private' | 'tailnet' | 'public' | 'relay'

export type DesktopPairingNotification =
  | {
      kind: 'cli-offer-created'
      deviceId: string
      scope: DeviceScope
      createdAt: number
    }
  | {
      kind: 'device-paired'
      deviceId: string
      deviceName: string
      scope: DeviceScope
      source: DesktopPairingConnectionSource
      pairedAt: number
      /** A phone signed in to this computer's account opened it, with no code. */
      viaAccount?: true
    }
