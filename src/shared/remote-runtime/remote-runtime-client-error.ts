export type RemoteRuntimePairingStage = 'connect' | 'host-identity' | 'access-grant' | 'runtime'

/** How a call's own socket failed without a close frame. */
export type RemoteRuntimeSocketFailure =
  | 'connect_timeout'
  | 'connect_refused'
  | 'connect_dropped'
  | 'connection_lost'
  | 'host_silent'

/** Separate error type from ws/tweetnacl imports: mobile’s transitive type graph has no Node-only dependencies installed. */
export class RemoteRuntimeClientError extends Error {
  readonly code: string
  /** Structured recovery data must survive the WebSocket adapter unchanged. */
  readonly data?: unknown
  readonly pairingStage?: RemoteRuntimePairingStage
  readonly closeCode?: number
  readonly socketFailure?: RemoteRuntimeSocketFailure

  constructor(
    code: string,
    message: string,
    details?: {
      data?: unknown
      pairingStage?: RemoteRuntimePairingStage
      closeCode?: number
      socketFailure?: RemoteRuntimeSocketFailure
    }
  ) {
    super(message)
    this.name = 'RemoteRuntimeClientError'
    this.code = code
    this.data = details?.data
    this.pairingStage = details?.pairingStage
    this.closeCode = details?.closeCode
    this.socketFailure = details?.socketFailure
  }
}

/** Marks a RemoteRuntimeClientError as unsent while preserving its metadata and any existing object data. */
export function withRemoteRuntimeRequestUnsent(error: Error): Error {
  if (!(error instanceof RemoteRuntimeClientError)) {
    return error
  }
  const data =
    error.data === undefined
      ? { requestSent: false }
      : error.data !== null && typeof error.data === 'object' && !Array.isArray(error.data)
        ? { ...error.data, requestSent: false }
        : error.data
  return new RemoteRuntimeClientError(error.code, error.message, {
    pairingStage: error.pairingStage,
    closeCode: error.closeCode,
    socketFailure: error.socketFailure,
    data
  })
}

/** Drops transport-level `requestSent` custody when an error crosses a boundary that already ran or received the call. */
export function stripRequestSentData(data: unknown): unknown {
  if (!data || typeof data !== 'object' || Array.isArray(data) || !('requestSent' in data)) {
    return data
  }
  const entries = Object.entries(data).filter(([key]) => key !== 'requestSent')
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}
