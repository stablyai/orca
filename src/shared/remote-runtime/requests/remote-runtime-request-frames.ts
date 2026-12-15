import {
  RuntimeRpcEnvelopeSchema,
  type RuntimeRpcResponse,
  isKeepaliveFrame
} from '../rpc/runtime-rpc-envelope'
import { RemoteRuntimeClientError } from '../remote-runtime-client-error'
import {
  assertJsonTextStructureWithinLimits,
  JsonTextStructureCapacityError
} from '../../json-stream/json-text-structure-limit'
import type {
  PairedE2EEAuthReply,
  PairedE2EEReadyVerdict
} from '../e2ee/paired-e2ee-client-handshake'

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
  if (!(error instanceof RemoteRuntimeClientError)) {
    return false
  }
  const data = error.data
  return (
    typeof data === 'object' &&
    data !== null &&
    'reason' in data &&
    data.reason === JSON_STRUCTURE_LIMIT_REASON
  )
}

export function remoteRuntimeReadyError(
  verdict: PairedE2EEReadyVerdict,
  details?: { pairingStage: 'host-identity' }
): RemoteRuntimeClientError | null {
  if (verdict === 'accepted') {
    return null
  }
  if (verdict === 'host_key_changed') {
    return new RemoteRuntimeClientError('invalid_runtime_response', HOST_KEY_CHANGED_MESSAGE, {
      ...details,
      data: { reason: HOST_KEY_CHANGED_REASON }
    })
  }
  return new RemoteRuntimeClientError(
    'invalid_runtime_response',
    verdict === 'invalid'
      ? 'Remote Orca runtime returned an invalid E2EE handshake frame.'
      : 'Remote Orca runtime returned an unexpected E2EE handshake frame.',
    details
  )
}

// data.reason of a ready naming a key other than the pinned one; the ready is unauthenticated, so it may be interception.
const HOST_KEY_CHANGED_REASON = 'host_key_changed'
const HOST_KEY_CHANGED_MESSAGE =
  'The Orca server at this address presented a different identity key than the one saved when it was paired. Either it was reset or reinstalled, or something else is answering at this address. If you reset it, remove this pairing and pair again with a new code from that server.'

/** The server answered with another identity key than the pinned one. */
export function isHostKeyChangedError(error: unknown): boolean {
  if (!(error instanceof RemoteRuntimeClientError)) {
    return false
  }
  const data = error.data
  return (
    typeof data === 'object' &&
    data !== null &&
    'reason' in data &&
    data.reason === HOST_KEY_CHANGED_REASON
  )
}

export function remoteRuntimeAuthReplyError(
  reply: PairedE2EEAuthReply
): RemoteRuntimeClientError | null {
  if (reply.kind === 'authenticated') {
    return null
  }
  if (reply.kind === 'invalid') {
    return invalidRemoteRuntimeResponseError(
      'Remote Orca runtime returned an invalid E2EE auth frame.'
    )
  }
  return new RemoteRuntimeClientError(
    reply.errorCode === 'unauthorized' ? 'unauthorized' : 'invalid_runtime_response',
    'Remote Orca runtime rejected the pairing token.'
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
  const parsed = RuntimeRpcEnvelopeSchema.safeParse(raw)
  if (!parsed.success || '_keepalive' in parsed.data) {
    return {
      type: 'error',
      error: invalidRemoteRuntimeResponseError(
        'Remote Orca runtime returned an invalid response frame.'
      )
    }
  }
  return { type: 'response', response: parsed.data as RuntimeRpcResponse<unknown> }
}
