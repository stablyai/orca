import { evaluateRuntimeCompat } from '../protocol/protocol-compat'
import {
  MIN_COMPATIBLE_RUNTIME_SERVER_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '../protocol/protocol-version'
import type { PublicKnownRuntimeEnvironment } from '../host-catalog/runtime-environments'
import type { RuntimeStatus } from '../session-graph/runtime-session-contracts'

export type RemotePairingFailureKind =
  | 'host-unreachable'
  | 'host-identity-mismatch'
  | 'access-link-invalid'
  | 'protocol-incompatible'
  | 'connection-interrupted'
  | 'environment-save-failed'
  /** A re-pair link that reaches a server other than the saved one. */
  | 'different-server'
  /** The user cancelled before the link was saved. */
  | 'cancelled'

export type RemotePairingFailure = {
  ok: false
  kind: RemotePairingFailureKind
  /** English text; older clients show it as-is. */
  message: string
  /** Absent from older hosts; clients then show `message`. */
  errorCode?: string
  errorParams?: Record<string, string | number>
}

export type VerifyAndAddRuntimeEnvironmentResult =
  | {
      ok: true
      environment: PublicKnownRuntimeEnvironment
      runtimeStatus: RuntimeStatus
      /** The link was for a saved server, which kept its name and took the new connection. */
      updatedExisting?: true
    }
  | RemotePairingFailure

/** Stages of a pairing verification the UI can show while it waits. */
export type PairingVerificationStage = 'verifying' | 'saving' | 'connecting'

/** Outcome of a cancel attempt: accepted, refused because the handoff is already durable, or unknown. */
export type PairingVerificationCancelResult = 'cancelled' | 'committed' | 'not-found'

/** Main reports each stage of an in-flight pairing verification for one request id. */
export const PAIRING_VERIFICATION_STAGE_CHANNEL = 'runtimeEnvironments:pairingVerificationStage'
export const PAIRING_VERIFICATION_CANCEL_CHANNEL =
  'runtimeEnvironments:cancelVerifyAndAddFromPairingCode'

export type PairingVerificationStageEvent = {
  requestId: string
  stage: PairingVerificationStage
}

export function cancelledPairingVerificationResult(): RemotePairingFailure {
  return { ok: false, kind: 'cancelled', message: 'Cancelled.' }
}

const RUNTIME_GRAPH_STATUSES = new Set(['ready', 'reloading', 'unavailable'])

function isNonNegativeSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0
}

function hasValidRuntimeStatus(status: Record<string, unknown>): boolean {
  return (
    typeof status.runtimeId === 'string' &&
    status.runtimeId.length > 0 &&
    isNonNegativeSafeInteger(status.rendererGraphEpoch) &&
    typeof status.graphStatus === 'string' &&
    RUNTIME_GRAPH_STATUSES.has(status.graphStatus) &&
    (status.authoritativeWindowId === null ||
      isNonNegativeSafeInteger(status.authoritativeWindowId)) &&
    isNonNegativeSafeInteger(status.liveTabCount) &&
    isNonNegativeSafeInteger(status.liveLeafCount) &&
    (status.deviceScope === undefined ||
      status.deviceScope === 'mobile' ||
      status.deviceScope === 'runtime') &&
    (status.capabilities === undefined ||
      (Array.isArray(status.capabilities) &&
        status.capabilities.every((capability) => typeof capability === 'string')))
  )
}

export function verifyRemotePairingRuntimeStatus(
  value: unknown
): { ok: true; runtimeStatus: RuntimeStatus } | RemotePairingFailure {
  if (typeof value !== 'object' || value === null) {
    return {
      ok: false,
      kind: 'connection-interrupted',
      message: 'The remote host returned an invalid status response.'
    }
  }
  const status = value as Partial<RuntimeStatus> & Record<string, unknown>
  if (status.deviceScope === 'mobile') {
    return {
      ok: false,
      kind: 'access-link-invalid',
      message: 'This link grants mobile-only access. Generate a link for another Orca client.'
    }
  }
  const versionFields = [
    status.runtimeProtocolVersion,
    status.protocolVersion,
    status.minCompatibleRuntimeClientVersion,
    status.minCompatibleMobileVersion
  ]
  if (
    versionFields.some(
      (version) => version !== undefined && (!Number.isSafeInteger(version) || Number(version) < 0)
    )
  ) {
    return {
      ok: false,
      kind: 'connection-interrupted',
      message: 'The remote host returned an invalid protocol version.'
    }
  }
  const compatibility = evaluateRuntimeCompat({
    clientProtocolVersion: RUNTIME_PROTOCOL_VERSION,
    minCompatibleServerProtocolVersion: MIN_COMPATIBLE_RUNTIME_SERVER_VERSION,
    serverProtocolVersion: status.runtimeProtocolVersion ?? status.protocolVersion,
    serverMinCompatibleClientProtocolVersion:
      status.minCompatibleRuntimeClientVersion ?? status.minCompatibleMobileVersion
  })
  if (compatibility.kind === 'blocked') {
    return {
      ok: false,
      kind: 'protocol-incompatible',
      message:
        compatibility.reason === 'client-too-old'
          ? 'Update this Orca client before adding the remote host.'
          : 'Update Orca on the remote host before adding it.'
    }
  }
  if (!hasValidRuntimeStatus(status)) {
    return {
      ok: false,
      kind: 'connection-interrupted',
      message: 'The remote host returned an invalid status response.'
    }
  }
  return { ok: true, runtimeStatus: value as RuntimeStatus }
}
