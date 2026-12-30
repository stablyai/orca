import type { RuntimeRpcResponse } from '../rpc/runtime-rpc-envelope'
import { isKeepaliveFrame, parseRuntimeRpcEnvelope } from '../rpc/runtime-rpc-envelope-parse'
import { RemoteRuntimeClientError } from '../remote-runtime-client-error'
import {
  assertJsonTextStructureWithinLimits,
  JsonTextStructureCapacityError
} from '../../json-stream/json-text-structure-limit'
import {
  PAIRED_E2EE_HOST_KEY_MISMATCH_MESSAGE,
  PairedE2EEDowngradeError,
  type PairedE2EEAuthReply,
  type PairedE2EEReadyVerdict
} from '../e2ee/paired-e2ee-client-handshake'
import type { RemoteRuntimePairingStage } from '../remote-runtime-client-error'
import { errorMessage } from '../../errors/error-message'

export const REMOTE_RUNTIME_JSON_STRUCTURE_LIMITS = {
  structuralTokens: 256 * 1024,
  nestingDepth: 64
} as const

export function parseRemoteRuntimeJsonText(content: string): unknown {
  assertJsonTextStructureWithinLimits(content, REMOTE_RUNTIME_JSON_STRUCTURE_LIMITS)
  return JSON.parse(content) as unknown
}

// Why: workspace rows average about 16 bytes per token, so a reply under the 4 MiB frame cap can pass
// 256K tokens; a shared control socket that refused it closed with every call on it. Requests keep 256K.
export const REMOTE_RUNTIME_REPLY_JSON_STRUCTURE_LIMITS = {
  structuralTokens: 512 * 1024,
  nestingDepth: 64
} as const

export function parseRemoteRuntimeReplyText(content: string): unknown {
  assertJsonTextStructureWithinLimits(content, REMOTE_RUNTIME_REPLY_JSON_STRUCTURE_LIMITS)
  return JSON.parse(content) as unknown
}

export type ParsedRemoteRuntimeFrame =
  | { type: 'keepalive' }
  | { type: 'response'; response: RuntimeRpcResponse<unknown> }
  | { type: 'error'; error: RemoteRuntimeClientError }

export function remoteRuntimeUnavailableError(
  message = 'Remote Orca runtime closed the connection.'
): RemoteRuntimeClientError {
  return new RemoteRuntimeClientError('remote_runtime_unavailable', message)
}

export function remoteRuntimeTimeoutError(): RemoteRuntimeClientError {
  return new RemoteRuntimeClientError(
    'runtime_timeout',
    'Timed out waiting for the remote Orca runtime to respond.'
  )
}

export function invalidRemoteRuntimeResponseError(message: string): RemoteRuntimeClientError {
  return new RemoteRuntimeClientError('invalid_runtime_response', message)
}

// data.reason of a reply the reader refused for its JSON structure size, not for being malformed.
const JSON_STRUCTURE_LIMIT_REASON = 'json_structure_limit'

/** The invalid-frame error for a reply the reader could not parse; a structure-limit refusal says so. */
export function unparsedRemoteRuntimeFrameError(
  parseError: unknown,
  details?: { pairingStage: 'runtime' }
): RemoteRuntimeClientError {
  const tooLarge = parseError instanceof JsonTextStructureCapacityError
  return new RemoteRuntimeClientError(
    'invalid_runtime_response',
    'Remote Orca runtime returned an invalid response frame.',
    { ...details, ...(tooLarge ? { data: { reason: JSON_STRUCTURE_LIMIT_REASON } } : {}) }
  )
}

/** A whole reply was refused for exceeding the reader's JSON structure limit. */
export function isJsonStructureLimitError(error: unknown): boolean {
  return hasErrorReason(error, JSON_STRUCTURE_LIMIT_REASON)
}

function hasErrorReason(error: unknown, reason: string): boolean {
  if (!(error instanceof RemoteRuntimeClientError)) {
    return false
  }
  const data = error.data
  return typeof data === 'object' && data !== null && 'reason' in data && data.reason === reason
}

// data.reason when the server's E2EE v2 ready frame carries a different public key than pinned.
export const HOST_KEY_MISMATCH_REASON = 'host_key_mismatch'

/** Another server answered: its key is not the one this client pinned. */
export function isHostKeyMismatchError(error: unknown): boolean {
  return hasErrorReason(error, HOST_KEY_MISMATCH_REASON)
}

export function hostKeyMismatchError(): RemoteRuntimeClientError {
  return new RemoteRuntimeClientError(
    'invalid_runtime_response',
    PAIRED_E2EE_HOST_KEY_MISMATCH_MESSAGE,
    {
      pairingStage: 'host-identity',
      data: { reason: HOST_KEY_MISMATCH_REASON }
    }
  )
}

// data.reason when a legacy handshake was refused because this host is latched to E2EE v2.
export const E2EE_DOWNGRADE_REFUSED_REASON = 'e2ee_downgrade_refused'

export function isE2EEDowngradeRefusedError(error: unknown): boolean {
  return hasErrorReason(error, E2EE_DOWNGRADE_REFUSED_REASON)
}

export function toRemoteRuntimeHandshakeError(
  error: unknown,
  details?: { pairingStage?: RemoteRuntimePairingStage }
): RemoteRuntimeClientError {
  if (error instanceof PairedE2EEDowngradeError) {
    return remoteRuntimeReadyError('downgrade_refused', details)!
  }
  if (error instanceof RemoteRuntimeClientError) {
    return error
  }
  return new RemoteRuntimeClientError('remote_runtime_unavailable', errorMessage(error), details)
}

export function remoteRuntimeReadyError(
  verdict: PairedE2EEReadyVerdict,
  details?: { pairingStage?: RemoteRuntimePairingStage }
): RemoteRuntimeClientError | null {
  switch (verdict) {
    case 'accepted':
      return null
    case 'host_key_mismatch':
      return hostKeyMismatchError()
    case 'invalid':
      return new RemoteRuntimeClientError(
        'invalid_runtime_response',
        'Remote Orca runtime returned an invalid E2EE handshake frame.',
        details
      )
    case 'downgrade_refused':
      return new RemoteRuntimeClientError(
        'invalid_runtime_response',
        'Remote Orca runtime attempted an E2EE downgrade.',
        { ...details, data: { reason: E2EE_DOWNGRADE_REFUSED_REASON } }
      )
    case 'unexpected':
      return new RemoteRuntimeClientError(
        'invalid_runtime_response',
        'Remote Orca runtime returned an unexpected E2EE handshake frame.',
        details
      )
  }
}

export function remoteRuntimeAuthReplyError(
  reply: PairedE2EEAuthReply,
  details?: { pairingStage?: RemoteRuntimePairingStage }
): RemoteRuntimeClientError | null {
  if (reply.kind === 'authenticated') {
    return null
  }
  if (reply.kind === 'downgrade_refused') {
    return remoteRuntimeReadyError('downgrade_refused', details)!
  }
  if (reply.kind === 'invalid') {
    return new RemoteRuntimeClientError(
      'invalid_runtime_response',
      'Remote Orca runtime returned an invalid E2EE auth frame.',
      details
    )
  }
  const code = reply.errorCode === 'unauthorized' ? 'unauthorized' : 'invalid_runtime_response'
  return new RemoteRuntimeClientError(
    code,
    'Remote Orca runtime rejected the pairing token.',
    details
      ? { pairingStage: code === 'unauthorized' ? 'access-grant' : details.pairingStage }
      : undefined
  )
}

export function parseRemoteRuntimeRpcFrame(plaintext: string): ParsedRemoteRuntimeFrame {
  let raw: unknown
  try {
    raw = parseRemoteRuntimeReplyText(plaintext)
  } catch (error) {
    return { type: 'error', error: unparsedRemoteRuntimeFrameError(error) }
  }
  if (isKeepaliveFrame(raw)) {
    return { type: 'keepalive' }
  }
  const parsed = parseRuntimeRpcEnvelope(raw)
  if (!parsed || '_keepalive' in parsed) {
    return {
      type: 'error',
      error: invalidRemoteRuntimeResponseError(
        'Remote Orca runtime returned an invalid response frame.'
      )
    }
  }
  return { type: 'response', response: parsed }
}
