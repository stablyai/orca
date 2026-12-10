import {
  ORCAD_IDLE_STOP_CLOSE_CODE,
  RUNTIME_IDLE_STOPPED_ERROR_CODE
} from './orcad-lifecycle/orcad-idle-stop-signal'

export type RemoteRuntimePairingStage = 'connect' | 'host-identity' | 'access-grant' | 'runtime'

/** Separate error type from ws/tweetnacl imports: mobile’s transitive type graph has no Node-only dependencies installed. */
export class RemoteRuntimeClientError extends Error {
  readonly code: string
  /** Structured recovery data must survive the WebSocket adapter unchanged. */
  readonly data?: unknown
  readonly pairingStage?: RemoteRuntimePairingStage
  readonly closeCode?: number
  /** True when the request frame had already left on the wire before the failure settled. */
  readonly deliveryUnknown?: true

  constructor(
    code: string,
    message: string,
    details?: {
      data?: unknown
      pairingStage?: RemoteRuntimePairingStage
      closeCode?: number
      deliveryUnknown?: boolean
    }
  ) {
    super(message)
    this.name = 'RemoteRuntimeClientError'
    this.code = code
    this.data = details?.data
    this.pairingStage = details?.pairingStage
    this.closeCode = details?.closeCode
    this.deliveryUnknown = details?.deliveryUnknown === true ? true : undefined
  }
}

function cloneRemoteRuntimeClientError(
  error: RemoteRuntimeClientError,
  deliveryUnknown?: boolean
): RemoteRuntimeClientError {
  return new RemoteRuntimeClientError(error.code, error.message, {
    data: error.data,
    pairingStage: error.pairingStage,
    closeCode: error.closeCode,
    deliveryUnknown
  })
}

/** Clones a transport error with `deliveryUnknown: true`, preserving all metadata.
 *  Idle-stop close 4410 promises nothing unanswered ran, so it is never marked unknown. */
export function withRemoteRuntimeDeliveryUnknown(error: Error): Error {
  if (
    !(error instanceof RemoteRuntimeClientError) ||
    error.constructor !== RemoteRuntimeClientError ||
    error.deliveryUnknown ||
    error.code === RUNTIME_IDLE_STOPPED_ERROR_CODE ||
    error.closeCode === ORCAD_IDLE_STOP_CLOSE_CODE
  ) {
    return error
  }
  return cloneRemoteRuntimeClientError(error, true)
}

/** Strips `deliveryUnknown` from a preflight failure (such as `status.get`) before a caller's own call ran. */
export function withoutRemoteRuntimeDeliveryUnknown(error: unknown): unknown {
  if (
    !(error instanceof RemoteRuntimeClientError) ||
    error.constructor !== RemoteRuntimeClientError ||
    !error.deliveryUnknown
  ) {
    return error
  }
  return cloneRemoteRuntimeClientError(error)
}
