import type {
  SaelixConnectAuthenticationHeader,
  SaelixConnectManifest
} from '../saelix-connect/discovery-manifest'
import type { MiotsuConnectionError } from './miotsu-connection-error'

/** Every cache, credential and consumer-side link is keyed by both members. REQ-013. */
export type MiotsuConnectionKey = Readonly<{
  installationId: string
  apiOrigin: string
}>

export type MiotsuAuthenticationPin = Readonly<{
  type: 'api-key'
  header: SaelixConnectAuthenticationHeader
  scheme?: 'Bearer'
}>

export type MiotsuAuthenticationDecision =
  | { status: 'none' }
  | { status: 'pinned'; pin: MiotsuAuthenticationPin }
  | {
      status: 'reconfirmation_required'
      pinned: MiotsuAuthenticationPin
      next: MiotsuAuthenticationPin | null
    }

export type MiotsuRefusedCapabilityReason =
  | 'deferred'
  | 'not_implemented'
  | 'version_not_implemented'

export type MiotsuEnabledCapability = Readonly<{ name: string; version: number }>

export type MiotsuRefusedCapability = Readonly<{
  name: string
  version: number
  reason: MiotsuRefusedCapabilityReason
}>

export type MiotsuCapabilityDecision = Readonly<{
  enabled: readonly MiotsuEnabledCapability[]
  refused: readonly MiotsuRefusedCapability[]
}>

export type MiotsuScopeDecision = Readonly<{
  accepted: readonly string[]
  refused: readonly string[]
}>

/** Pinned DNS answers by URL hostname; API requests must present the pin for their host. */
export type MiotsuPinnedAddresses = Readonly<Record<string, readonly string[]>>

export type MiotsuPendingConfirmation =
  | { kind: 'redirect_origin'; origin: string }
  | { kind: 'api_origin'; origin: string }
  | {
      kind: 'authentication'
      pinned: MiotsuAuthenticationPin
      next: MiotsuAuthenticationPin | null
    }

export type MiotsuConnection = {
  key: MiotsuConnectionKey
  manifest: SaelixConnectManifest
  manifestOrigin: string
  webOrigin: string
  apiOrigin: string
  apiBaseUrl: string
  loopbackHttp: boolean
  authentication: MiotsuAuthenticationDecision
  capabilities: MiotsuCapabilityDecision
  scopes: MiotsuScopeDecision
  interfaces: Readonly<{ mcp: 'ignored' | 'absent' }>
  /** Retained so a later API client cannot re-resolve and be rebound. */
  pinnedAddresses: MiotsuPinnedAddresses
  pendingConfirmations: readonly MiotsuPendingConfirmation[]
}

/**
 * A discovery either connects, asks the settings flow to confirm a decision it cannot take on the
 * user's behalf, or fails with a typed error. No result implies a credential was sent.
 */
export type MiotsuDiscoveryResult =
  | { status: 'connected'; connection: MiotsuConnection; cached: boolean }
  | {
      status: 'confirmation_required'
      /** Null when the redirect target was not fetched, so no manifest exists yet. */
      connection: MiotsuConnection | null
      pending: readonly MiotsuPendingConfirmation[]
    }
  | { status: 'failed'; error: MiotsuConnectionError }
