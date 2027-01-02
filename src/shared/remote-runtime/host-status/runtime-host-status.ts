import type { RemoteRuntimeSharedConnectionDiagnostics } from '../control/remote-runtime-shared-control-types'
import { HOST_KEY_MISMATCH_REASON } from '../requests/remote-runtime-request-frames'
import type { RuntimeRpcFailure, RuntimeRpcResponse } from '../rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../session-graph/runtime-session-contracts'
import { errorMessage } from '../../errors/error-message'

export const RUNTIME_HOST_STATUS_CHANNEL = 'runtimeEnvironments:statusChanged'

/** Why a host refused this client: its pairing was revoked, its host now runs another server, or the versions cannot talk. */
export type RuntimeHostBlockedReason = 'access-revoked' | 'server-replaced' | 'incompatible'

/** Status code for a managed host whose own Orca server is no longer the paired one. */
export const RUNTIME_SERVER_REPLACED_STATUS_CODE = 'orcad_server_replaced'

/** Local client state; never exchanged with the paired host. */
export type RuntimeHostStatusSnapshot = {
  environmentId: string
  pairingRevision: number
  sequence: number
  checkedAt: number
  status: RuntimeStatus | null
  verification: 'checking' | 'verified' | 'unavailable' | 'blocked'
  /** Set only while a refused status probe holds `verification` at blocked. */
  blockedReason?: RuntimeHostBlockedReason
  transport: 'unknown' | 'connecting' | 'ready' | 'disconnected'
  remoteControl?: RemoteRuntimeSharedConnectionDiagnostics | null
  retired?: true
  /** Retired only because its host opted out of reconnecting on launch; the user disconnected nothing. */
  heldAtLaunch?: true
  /** WSL hosts only: checks have gone unanswered long enough to say so. */
  unanswered?: true
  /** A host shared with this account, reached over its share: it is in no paired-server catalog. */
  sharedHost?: true
}

/** A host's snapshot before its first check. */
export function uncheckedRuntimeHostStatusSnapshot(
  host: Pick<RuntimeHostStatusSnapshot, 'environmentId' | 'pairingRevision' | 'sharedHost'>,
  sequence: number
): RuntimeHostStatusSnapshot {
  return {
    environmentId: host.environmentId,
    pairingRevision: host.pairingRevision,
    sequence,
    checkedAt: 0,
    status: null,
    verification: 'checking',
    transport: 'unknown',
    ...(host.sharedHost ? { sharedHost: true } : {})
  }
}

/** Share projected status and its snapshot evidence; optional fields let structural copies silently miss new semantics. */
export type RuntimeEnvironmentStatus = {
  snapshot?: RuntimeHostStatusSnapshot
  status: RuntimeStatus | null
  remoteControl?: RuntimeStatus['remoteControl'] | null
  appVersion?: string | null
  checkedAt: number
  /** Connection identity fences caches/stamps/settlement; advancing it invalidates the session mirror. */
  connectionGeneration?: number
  /** Resubscribe edge after contact returns, never cache/fence identity: flaps must not move connectionGeneration (#19647). */
  hostContactEpoch?: number
}

/** The store entry a status snapshot stands for: its status counts only while verified and current. */
export function runtimeEnvironmentStatusFromSnapshot(
  snapshot: RuntimeHostStatusSnapshot
): RuntimeEnvironmentStatus {
  const status = snapshot.verification === 'verified' && !snapshot.retired ? snapshot.status : null
  return {
    snapshot,
    checkedAt: snapshot.checkedAt,
    status:
      status && snapshot.remoteControl
        ? { ...status, remoteControl: snapshot.remoteControl }
        : status,
    remoteControl: snapshot.remoteControl
  }
}

/** The snapshot keeps the last answered status through unverifiable probes; projected entry.status does not. */
export function lastVerifiedRuntimeStatus<Status = RuntimeStatus>(
  entry: { status?: Status | null; snapshot?: { status: Status | null } | null } | null | undefined
): Status | null {
  return entry?.snapshot?.status ?? entry?.status ?? null
}

/** Only explicit retirement or auth/protocol refusal withdraws prior host facts; transport loss cannot prove them gone
 * (docs/agents-md-refs/ssh-execution-boundary.md). */
export function isRuntimeHostContactRevoked(
  entry:
    | { snapshot?: Pick<RuntimeHostStatusSnapshot, 'verification' | 'retired'> | null }
    | null
    | undefined
): boolean {
  const snapshot = entry?.snapshot
  return Boolean(snapshot && (snapshot.retired || snapshot.verification === 'blocked'))
}

export function isPairingRefusedReason(reason: RuntimeHostBlockedReason | undefined): boolean {
  return reason === 'access-revoked' || reason === 'server-replaced'
}

/** The host answered and refused this pairing: only re-pairing or forgetting it helps, never a retry. */
export function isRuntimeHostPairingRefused(
  entry:
    | {
        snapshot?: Pick<
          RuntimeHostStatusSnapshot,
          'verification' | 'retired' | 'blockedReason'
        > | null
      }
    | null
    | undefined
): boolean {
  const snapshot = entry?.snapshot
  return Boolean(
    snapshot &&
    !snapshot.retired &&
    snapshot.verification === 'blocked' &&
    isPairingRefusedReason(snapshot.blockedReason)
  )
}

/** The dial failed or nothing answered: no evidence the server is there. */
export const UNREACHED_RUNTIME_HOST_CODES: ReadonlySet<string> = new Set([
  'remote_runtime_unavailable',
  'runtime_timeout',
  'runtime_unavailable'
])

export type RuntimeHostStatusResponse = RuntimeRpcResponse<RuntimeStatus>

export function runtimeHostStatusTimeout(
  transport: RuntimeHostStatusSnapshot['transport']
): RuntimeRpcFailure {
  return runtimeHostStatusFailure(
    'runtime_unavailable',
    transport === 'ready'
      ? 'Status request timed out.'
      : 'Timed out waiting for the remote Orca runtime.'
  )
}

export function runtimeHostStatusFailure(code: string, message: string): RuntimeRpcFailure {
  return { id: 'status.get', ok: false, error: { code, message } }
}

export function runtimeHostStatusError(error: unknown): RuntimeRpcFailure {
  const code =
    error instanceof Error && 'code' in error && typeof error.code === 'string'
      ? error.code
      : 'runtime_unavailable'
  const failure = runtimeHostStatusFailure(code, errorMessage(error))
  const data =
    typeof error === 'object' && error !== null && 'data' in error ? error.data : undefined
  return isHostKeyMismatchData(data) ? { ...failure, error: { ...failure.error, data } } : failure
}

function isHostKeyMismatchData(data: unknown): boolean {
  return (
    typeof data === 'object' &&
    data !== null &&
    'reason' in data &&
    data.reason === HOST_KEY_MISMATCH_REASON
  )
}

/** A valid Orca server with a different pinned host key answered at this address (e.g. dual-boot IP reuse). */
export function isHostKeyMismatchFailure(response: RuntimeRpcFailure): boolean {
  return isHostKeyMismatchData(response.error.data)
}

// A Relay credential the cell refused, with none left to dial, ends as a refusal does: no retry.
const ACCESS_REVOKED_CODES = [
  'unauthorized',
  'forbidden',
  'relay_credential_unavailable',
  'relay_credential_mismatch'
]

/** Null when the failure is transient and verification should keep retrying. */
export function runtimeHostStatusBlockedReason(
  response: RuntimeRpcFailure
): RuntimeHostBlockedReason | null {
  // A foreign host key is not a protocol mismatch: the paired OS may be off, so keep retrying instead of "Update needed".
  if (isHostKeyMismatchFailure(response)) {
    return null
  }
  if (ACCESS_REVOKED_CODES.includes(response.error.code)) {
    return 'access-revoked'
  }
  if (response.error.code === RUNTIME_SERVER_REPLACED_STATUS_CODE) {
    return 'server-replaced'
  }
  return [
    'invalid_argument',
    'invalid_runtime_response',
    'protocol_version_mismatch',
    'method_not_found',
    'unsupported_method'
  ].includes(response.error.code)
    ? 'incompatible'
    : null
}
