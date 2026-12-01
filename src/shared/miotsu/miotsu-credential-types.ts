import type { SaelixConnectManifest } from '../saelix-connect/discovery-manifest'
import type { MiotsuAuthenticationPin, MiotsuPendingConfirmation } from './miotsu-connection-types'

/** Consumer-side credential and connection outcomes; the protocol codes stay in discovery. */
export const MIOTSU_CREDENTIAL_ERROR_CODES = [
  'invalid_request',
  'keychain_unavailable',
  'credential_unreadable',
  'credential_missing',
  'discovery_failed',
  'confirmation_required',
  'authentication_unavailable',
  'reauth_required',
  'insufficient_scope',
  'forbidden',
  'not_visible',
  'conflict',
  'precondition_failed',
  'precondition_required',
  'rate_limited',
  'server_error',
  'transport',
  'redirect_rejected',
  'invalid_response',
  'connection_not_found',
  'ambiguous_connection',
  'revocation_failed',
  'storage_failed'
] as const

export type MiotsuCredentialErrorCode = (typeof MIOTSU_CREDENTIAL_ERROR_CODES)[number]

/** A typed failure the UI and CLI can explain. It never carries a token or a request header. */
export type MiotsuCredentialError = {
  code: MiotsuCredentialErrorCode
  message: string
  /** HTTP status when the failure came from an API response. */
  status?: number
  /** Discovery or API error code, never a response body. */
  detail?: string
  retryable?: boolean
  confirmations?: readonly MiotsuPendingConfirmation[]
}

/** Credentials are isolated per `(installation.id, API origin, account)`. REQ-054. */
export type MiotsuCredentialKey = Readonly<{
  installationId: string
  apiOrigin: string
  account: string
}>

/** The highest conformance level the advertised manifest supports. */
export type MiotsuLevel = 1 | 2 | 3 | 4

export type MiotsuCredentialProtection =
  | { kind: 'os-keychain' }
  | { kind: 'unavailable'; reason: string }

export type MiotsuConnectionStatus = Readonly<{
  installationId: string
  apiOrigin: string
  account: string
  application: Readonly<{ id: string; name: string; version?: string }>
  apiBaseUrl: string
  webOrigin: string
  level: MiotsuLevel
  scopes: readonly string[]
  expiresAt: string | null
  connectedAt: string
  lastVerifiedAt: string | null
  credentialPresent: boolean
}>

export type MiotsuVerification = Readonly<{
  status: MiotsuConnectionStatus
  identity: Readonly<{
    installationId: string
    apiOrigin: string
    applicationId: string
    applicationName: string
  }>
  scopes: readonly string[]
  level: MiotsuLevel
  expiresAt: string | null
  capabilities: readonly Readonly<{ name: string; version: number }>[]
}>

export type MiotsuConnectArgs = Readonly<{
  baseUrl: string
  token: string
  account?: string
  /** The token expiry, when the caller created the token and knows it. */
  expiresAt?: string | null
  allowLoopbackHttp?: boolean
  confirmApiOrigin?: boolean
  confirmAuthentication?: boolean
}>

export type MiotsuStatusArgs = Readonly<{ account?: string }>

export type MiotsuSelectionArgs = Readonly<{
  installationId?: string
  apiOrigin?: string
  account?: string
}>

export type MiotsuConnectResult =
  | { ok: true; status: MiotsuConnectionStatus }
  | { ok: false; error: MiotsuCredentialError }

export type MiotsuStatusResult =
  | {
      ok: true
      connections: readonly MiotsuConnectionStatus[]
      credentialProtection: MiotsuCredentialProtection
    }
  | { ok: false; error: MiotsuCredentialError }

export type MiotsuDisconnectResult =
  | {
      ok: true
      revoked: boolean
      connection: Readonly<{ installationId: string; apiOrigin: string; account: string }>
    }
  | { ok: false; error: MiotsuCredentialError; kept: true }

export type MiotsuVerifyResult =
  | { ok: true; verification: MiotsuVerification }
  | { ok: false; error: MiotsuCredentialError }

export type MiotsuStoredConnection = Readonly<{
  version: 1
  installationId: string
  apiOrigin: string
  account: string
  apiBaseUrl: string
  manifestOrigin: string
  webOrigin: string
  loopbackHttp: boolean
  authentication: MiotsuAuthenticationPin
  pinnedAddresses: Readonly<Record<string, readonly string[]>>
  level: MiotsuLevel
  scopes: readonly string[]
  expiresAt: string | null
  connectedAt: string
  lastVerifiedAt: string | null
  manifest: SaelixConnectManifest
}>
