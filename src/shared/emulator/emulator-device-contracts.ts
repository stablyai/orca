import type { EmulatorCodedMessage } from './emulator-failure-copy'

export type EmulatorBackendKind = 'ios' | 'android'

export type EmulatorStreamCodec = 'mjpeg' | 'h264'

export type EmulatorSessionInfo = {
  deviceUdid: string
  wsUrl: string
  streamUrl: string
  axUrl?: string
  helperPid?: number
  streamCodec?: EmulatorStreamCodec
  backend?: EmulatorBackendKind
}

export type EmulatorActiveSession = EmulatorSessionInfo & {
  worktreeId: string
  backend: EmulatorBackendKind
}

// IDs are opaque selectors resolved by each backend (simulator UDID, adb serial, or AVD name).
export type EmulatorDevice = {
  backend: EmulatorBackendKind
  id: string
  name: string
  state: 'shutdown' | 'booting' | 'booted'
  detail?: string
  isAvailable: boolean
  lastUsedAt?: string
  availabilityError?: string
  osVersion?: string
  apiLevel?: string
}

export type SimulatorDevice = {
  name: string
  udid: string
  state: string
  runtime: string
  isAvailable?: boolean
  lastUsedAt?: string
  availabilityError?: string
}

export type EmulatorToolchainCheck = { ok: boolean } & Partial<EmulatorCodedMessage>

export type EmulatorAvailability = EmulatorCodedMessage & {
  platform: NodeJS.Platform
  available: boolean
  devices: SimulatorDevice[]
  simctl: EmulatorToolchainCheck
  serveSim: EmulatorToolchainCheck
  android: EmulatorCodedMessage & { sdkFound: boolean; sdkPath?: string }
}
