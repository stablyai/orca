import type WebSocket from 'ws'
import type { PairedE2EEClientHandshake } from '../e2ee/paired-e2ee-client-handshake'
import type { RemoteRuntimeHandshakeState } from '../remote-runtime-client-handshake'
import { RemoteRuntimeClientError } from '../remote-runtime-client-error'
import type { RuntimeRpcResponse } from '../rpc/runtime-rpc-envelope'
import { parseRuntimeRpcEnvelope } from '../rpc/runtime-rpc-envelope-parse'
import {
  parseRemoteRuntimeReplyText,
  remoteRuntimeReadyError,
  toRemoteRuntimeHandshakeError
} from './remote-runtime-request-frames'
import {
  openSealedFrame,
  readSealedFrame,
  SEALED_FRAME_FAILURE_MESSAGES
} from '../remote-runtime-sealed-frame'
import { errorMessage } from '../../errors/error-message'

type SubscriptionFrameRouterOptions<TResult> = {
  handshake: PairedE2EEClientHandshake
  sealAuth: () => Promise<string>
  isSettled: () => boolean
  serializedRequest: string
  requestId: string
  send: (frame: string) => void
  fail: (error: RemoteRuntimeClientError) => void
  onAuthenticated: () => void
  // Responses to requests the caller sent over this same socket; unmatched ids stay a hard failure.
  resolvePendingRequest?: (response: RuntimeRpcResponse<unknown>) => boolean
  callbacks: {
    onResponse: (response: RuntimeRpcResponse<TResult>) => void
    onBinary?: (bytes: Uint8Array<ArrayBufferLike>) => void
  }
}

export class RemoteRuntimeSubscriptionFrameRouter<TResult> {
  state: RemoteRuntimeHandshakeState = 'awaiting_ready'

  constructor(private readonly options: SubscriptionFrameRouterOptions<TResult>) {}

  handleFrame(data: WebSocket.RawData, isBinary: boolean): void {
    const frame = readSealedFrame(data, isBinary)
    if (typeof frame !== 'string') {
      this.handleBinaryFrame(frame)
      return
    }
    if (this.state === 'awaiting_ready') {
      this.handleReadyFrame(frame)
      return
    }
    const plaintext = this.options.handshake.channel.openText(frame)
    if (plaintext === null) {
      this.options.fail(
        new RemoteRuntimeClientError(
          'invalid_runtime_response',
          'Remote Orca runtime returned an undecryptable frame.'
        )
      )
      return
    }
    if (this.state === 'awaiting_authenticated') {
      this.handleAuthenticatedFrame(plaintext)
      return
    }
    this.handleRpcFrame(plaintext)
  }

  private handleReadyFrame(frame: string): void {
    const error = remoteRuntimeReadyError(this.options.handshake.acceptReadyText(frame))
    if (error) {
      this.options.fail(error)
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
        this.options.fail(toRemoteRuntimeHandshakeError(error))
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
      this.options.fail(remoteRuntimeReadyError('downgrade_refused')!)
      return
    }
    if (authenticated.kind === 'invalid') {
      this.options.fail(
        new RemoteRuntimeClientError(
          'invalid_runtime_response',
          'Remote Orca runtime returned an invalid E2EE auth frame.'
        )
      )
      return
    }
    if (authenticated.kind !== 'authenticated') {
      const code =
        authenticated.errorCode === 'unauthorized' ? 'unauthorized' : 'invalid_runtime_response'
      this.options.fail(
        new RemoteRuntimeClientError(code, 'Remote Orca runtime rejected the pairing token.')
      )
      return
    }
    this.state = 'ready'
    try {
      this.options.send(this.options.handshake.channel.sealText(this.options.serializedRequest))
    } catch (error) {
      this.options.fail(toRemoteRuntimeHandshakeError(error))
      return
    }
    this.options.onAuthenticated()
  }

  private handleRpcFrame(plaintext: string): void {
    let raw: unknown
    try {
      raw = parseRemoteRuntimeReplyText(plaintext)
    } catch {
      this.options.fail(
        new RemoteRuntimeClientError(
          'invalid_runtime_response',
          'Remote Orca runtime returned an invalid response frame.'
        )
      )
      return
    }
    const parsed = parseRuntimeRpcEnvelope(raw)
    if (!parsed || '_keepalive' in parsed) {
      return
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the RPC envelope is validated; TResult is the caller's contract.
    const response = parsed as RuntimeRpcResponse<TResult>
    if (response.id === this.options.requestId) {
      this.deliver(() => this.options.callbacks.onResponse(response))
      return
    }
    if (this.options.resolvePendingRequest?.(response as RuntimeRpcResponse<unknown>)) {
      return
    }
    this.options.fail(
      new RemoteRuntimeClientError(
        'invalid_runtime_response',
        'Remote Orca runtime returned a mismatched response id.'
      )
    )
  }

  private handleBinaryFrame(frame: Uint8Array<ArrayBufferLike>): void {
    if (this.state !== 'ready') {
      this.options.fail(
        new RemoteRuntimeClientError(
          'invalid_runtime_response',
          'Remote Orca runtime returned binary data before authentication.'
        )
      )
      return
    }
    const opened = openSealedFrame(this.options.handshake, frame)
    if (opened.kind === 'failed') {
      this.options.fail(
        new RemoteRuntimeClientError(
          'invalid_runtime_response',
          opened.failure === 'undecryptable'
            ? 'Remote Orca runtime returned an undecryptable binary frame.'
            : SEALED_FRAME_FAILURE_MESSAGES[opened.failure]
        )
      )
      return
    }
    if (opened.kind === 'text') {
      this.handleRpcFrame(opened.text)
      return
    }
    this.deliver(() => this.options.callbacks.onBinary?.(opened.bytes))
  }

  // ws invokes this directly; route consumer throws to finishError instead of crashing the process.
  private deliver(emit: () => void): void {
    try {
      emit()
    } catch (error) {
      this.options.fail(
        error instanceof RemoteRuntimeClientError
          ? error
          : new RemoteRuntimeClientError('runtime_error', errorMessage(error))
      )
    }
  }
}
