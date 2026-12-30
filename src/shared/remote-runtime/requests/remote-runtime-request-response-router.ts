import type { PairedE2EEClientHandshake } from '../e2ee/paired-e2ee-client-handshake'
import type { RemoteRuntimeHandshakeState } from '../remote-runtime-client-handshake'
import { RemoteRuntimeClientError } from '../remote-runtime-client-error'
import type { RuntimeRpcResponse } from '../rpc/runtime-rpc-envelope'
import { isKeepaliveFrame, parseRuntimeRpcEnvelope } from '../rpc/runtime-rpc-envelope-parse'
import {
  parseRemoteRuntimeReplyText,
  remoteRuntimeReadyError,
  toRemoteRuntimeHandshakeError,
  unparsedRemoteRuntimeFrameError
} from './remote-runtime-request-frames'
import type { RuntimeStatus } from '../session-graph/runtime-session-contracts'
import {
  acceptSealedReady,
  openSealedText,
  type RemoteRuntimeSealedFrame
} from '../remote-runtime-sealed-frame'

type RequestResponseRouterOptions<TResult> = {
  handshake: PairedE2EEClientHandshake
  sealAuth: () => Promise<string>
  isSettled: () => boolean
  serializedStatusRequest: string | null
  requestId: string
  statusRequestId: string | null
  validateStatus?: (response: RuntimeRpcResponse<RuntimeStatus>) => void
  send: (frame: string) => void
  sendRequestedRpc: (status?: unknown) => void
  refreshTimeout: () => void
  finishError: (error: Error) => void
  finishResponse: (response: RuntimeRpcResponse<TResult>) => void
}

export class RemoteRuntimeRequestResponseRouter<TResult> {
  state: RemoteRuntimeHandshakeState = 'awaiting_ready'
  private awaitingRequestId: string
  private awaitingStatus: boolean

  constructor(private readonly options: RequestResponseRouterOptions<TResult>) {
    this.awaitingRequestId = options.statusRequestId ?? options.requestId
    this.awaitingStatus = options.statusRequestId !== null
  }

  get pairingStage(): 'connect' | 'host-identity' | 'runtime' {
    return this.state === 'awaiting_ready'
      ? 'connect'
      : this.state === 'awaiting_authenticated'
        ? 'host-identity'
        : 'runtime'
  }

  handleFrame(frame: RemoteRuntimeSealedFrame): void {
    if (this.state === 'awaiting_ready') {
      this.handleReadyFrame(frame)
      return
    }
    const opened = openSealedText(this.options.handshake, frame)
    if (opened.kind === 'failed') {
      this.options.finishError(
        new RemoteRuntimeClientError('invalid_runtime_response', opened.message, {
          pairingStage:
            this.state === 'awaiting_authenticated' ? 'host-identity' : this.pairingStage
        })
      )
      return
    }
    const plaintext = opened.text
    if (this.state === 'awaiting_authenticated') {
      this.handleAuthenticatedFrame(plaintext)
      return
    }
    this.handleRpcFrame(plaintext)
  }

  private handleReadyFrame(frame: RemoteRuntimeSealedFrame): void {
    const error = remoteRuntimeReadyError(acceptSealedReady(this.options.handshake, frame), {
      pairingStage: 'host-identity'
    })
    if (error) {
      this.options.finishError(error)
      return
    }
    this.state = 'awaiting_authenticated'
    void this.sendAuth()
  }

  private async sendAuth(): Promise<void> {
    let frame: string
    try {
      frame = await this.options.sealAuth()
    } catch (error) {
      if (!this.options.isSettled()) {
        this.options.finishError(
          toRemoteRuntimeHandshakeError(error, { pairingStage: 'host-identity' })
        )
      }
      return
    }
    if (!this.options.isSettled() && this.state === 'awaiting_authenticated') {
      this.options.send(frame)
    }
  }

  private handleAuthenticatedFrame(plaintext: string): void {
    const authenticated = this.options.handshake.classifyAuthReply(plaintext)
    if (authenticated.kind === 'downgrade_refused') {
      this.options.finishError(
        remoteRuntimeReadyError('downgrade_refused', { pairingStage: 'host-identity' })!
      )
      return
    }
    if (authenticated.kind === 'invalid') {
      this.options.finishError(
        new RemoteRuntimeClientError(
          'invalid_runtime_response',
          'Remote Orca runtime returned an invalid E2EE auth frame.',
          { pairingStage: 'host-identity' }
        )
      )
      return
    }
    if (authenticated.kind !== 'authenticated') {
      const code =
        authenticated.errorCode === 'unauthorized' ? 'unauthorized' : 'invalid_runtime_response'
      this.options.finishError(
        new RemoteRuntimeClientError(code, 'Remote Orca runtime rejected the pairing token.', {
          pairingStage: code === 'unauthorized' ? 'access-grant' : 'host-identity'
        })
      )
      return
    }
    this.state = 'ready'
    if (this.options.serializedStatusRequest) {
      this.options.send(
        this.options.handshake.channel.sealText(this.options.serializedStatusRequest)
      )
      return
    }
    this.options.sendRequestedRpc()
  }

  private handleRpcFrame(plaintext: string): void {
    let raw: unknown
    try {
      raw = parseRemoteRuntimeReplyText(plaintext)
    } catch (error) {
      this.options.finishError(unparsedRemoteRuntimeFrameError(error, { pairingStage: 'runtime' }))
      return
    }
    if (isKeepaliveFrame(raw)) {
      this.options.refreshTimeout()
      return
    }
    const parsed = parseRuntimeRpcEnvelope(raw)
    if (!parsed || '_keepalive' in parsed) {
      this.invalidResponse('Remote Orca runtime returned an invalid response frame.')
      return
    }
    if (parsed.id !== this.awaitingRequestId) {
      this.invalidResponse('Remote Orca runtime returned a mismatched response id.')
      return
    }
    if (this.awaitingStatus && this.options.validateStatus) {
      try {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the RPC envelope is validated; status payload validation runs inside validateStatus.
        this.options.validateStatus(parsed as RuntimeRpcResponse<RuntimeStatus>)
      } catch (error) {
        this.options.finishError(
          error instanceof Error
            ? error
            : new RemoteRuntimeClientError('runtime_error', String(error))
        )
        return
      }
      this.awaitingStatus = false
      this.awaitingRequestId = this.options.requestId
      this.options.refreshTimeout()
      if (parsed.ok) {
        this.options.handshake.observeStatusResult?.(parsed.result)
      }
      this.options.sendRequestedRpc(parsed.ok ? parsed.result : undefined)
      return
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the RPC envelope is validated; TResult is the caller's contract.
    this.options.finishResponse(parsed as RuntimeRpcResponse<TResult>)
  }

  private invalidResponse(message: string): void {
    this.options.finishError(
      new RemoteRuntimeClientError('invalid_runtime_response', message, {
        pairingStage: 'runtime'
      })
    )
  }
}
