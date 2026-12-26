export type RemoteRuntimePairingStage = 'connect' | 'host-identity' | 'access-grant' | 'runtime'

/** Separate error type from ws/tweetnacl imports: mobile’s transitive type graph has no Node-only dependencies installed. */
export class RemoteRuntimeClientError extends Error {
  readonly code: string
  /** Structured recovery data must survive the WebSocket adapter unchanged. */
  readonly data?: unknown
  readonly pairingStage?: RemoteRuntimePairingStage
  readonly closeCode?: number

  constructor(
    code: string,
    message: string,
    details?: {
      data?: unknown
      pairingStage?: RemoteRuntimePairingStage
      closeCode?: number
    }
  ) {
    super(message)
    this.name = 'RemoteRuntimeClientError'
    this.code = code
    this.data = details?.data
    this.pairingStage = details?.pairingStage
    this.closeCode = details?.closeCode
  }
}

/** Drops transport-level `requestSent` custody when an error crosses a boundary that already ran or received the call. */
export function stripRequestSentData(data: unknown): unknown {
  if (!data || typeof data !== 'object' || Array.isArray(data) || !('requestSent' in data)) {
    return data
  }
  const entries = Object.entries(data).filter(([key]) => key !== 'requestSent')
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}
