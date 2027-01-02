import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import { abortSignalReason } from '../../concurrency/abort-signal-reason'
import type { PairedRuntimeConnection } from '../pairing/paired-runtime-connection'
import { scheduleOrphanedRemoteRuntimeSocketClose } from '../remote-runtime-abort-orphaned-socket'
import { serializeRemoteRuntimeRpcRequest } from '../remote-runtime-memory-limits'
import type { PairedE2EEClientHandshake } from '../e2ee/paired-e2ee-client-handshake'
import {
  prepareRemoteRuntimeRequest,
  releaseRemoteRuntimePreparedRequest,
  takeRemoteRuntimePreparedRequest,
  toRemoteRuntimeRequestError,
  type RemoteRuntimePendingRequest,
  type RemoteRuntimePreparedRequest
} from './remote-runtime-prepared-request-admission'
import { captureRpcDispatchObserver } from './remote-runtime-dispatch-observation'
import {
  invalidRemoteRuntimeResponseError,
  remoteRuntimeAuthReplyError,
  remoteRuntimeReadyError,
  remoteRuntimeTimeoutError,
  remoteRuntimeUnavailableError
} from './remote-runtime-request-frames'
import { settleRemoteRuntimeRequestRpcFrame } from './remote-runtime-request-rpc-frame'
import type { RuntimeRpcResponse } from '../rpc/runtime-rpc-envelope'
import {
  rejectRemoteRuntimeRequestReadyWaiters,
  resolveRemoteRuntimeRequestReadyWaiters,
  waitForRemoteRuntimeRequestReady,
  type RemoteRuntimeRequestReadyWaiter
} from './remote-runtime-request-ready-waiters'
import { openRemoteRuntimeWebSocket } from './remote-runtime-request-websocket'
import * as sealedFrame from '../remote-runtime-sealed-frame'
import { sendRemoteRuntimeTokenAuth } from '../remote-runtime-client-handshake'
import { remoteRuntimeClientCapabilities } from '../remote-runtime-client-capabilities'
import type { RuntimeCapability } from '../protocol/protocol-version'
import { pairedRuntimeTokenCredential } from '../pairing/paired-runtime-connection'
type ConnectionState = 'closed' | 'awaiting_ready' | 'awaiting_authenticated' | 'ready'
const IDLE_CLOSE_MS = 60_000

export class RemoteRuntimeRequestConnection {
  private state: ConnectionState = 'closed'
  private ws: WebSocket | null = null
  private handshake: PairedE2EEClientHandshake | null = null
  private socketCleanup: (() => void) | null = null
  private readonly pendingRequests = new Map<string, RemoteRuntimePendingRequest<unknown>>()
  private readonly readyWaiters: RemoteRuntimeRequestReadyWaiter[] = []
  private idleCloseTimer: ReturnType<typeof setTimeout> | null = null
  private closeAfterDrain = false

  constructor(
    private readonly connection: PairedRuntimeConnection,
    private readonly additionalClientCapabilities: readonly RuntimeCapability[] = [],
    private readonly onReady?: () => void
  ) {}

  get clientCapabilities(): readonly RuntimeCapability[] {
    return this.additionalClientCapabilities
  }

  isReady(): boolean {
    return this.state === 'ready' && this.ws?.readyState === WebSocket.OPEN && !!this.handshake
  }

  request<TResult>(
    method: string,
    params: unknown,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<RuntimeRpcResponse<TResult>> {
    if (signal?.aborted) {
      return Promise.reject(abortSignalReason(signal))
    }
    const noteDispatched = captureRpcDispatchObserver()
    const requestId = randomUUID()
    let preparedRequest: RemoteRuntimePreparedRequest
    try {
      preparedRequest = prepareRemoteRuntimeRequest(this.pendingRequests, () =>
        serializeRemoteRuntimeRpcRequest({
          requestId,
          deviceToken: pairedRuntimeTokenCredential(this.connection).deviceToken,
          method,
          params
        })
      )
    } catch (error) {
      return Promise.reject(toRemoteRuntimeRequestError(error))
    }
    this.clearIdleCloseTimer()
    return new Promise<RuntimeRpcResponse<TResult>>((resolve, reject) => {
      const onAbort = (): void => {
        const error = abortSignalReason(signal!)
        this.rejectPendingRequest(requestId, error)
        scheduleOrphanedRemoteRuntimeSocketClose(
          () =>
            this.pendingRequests.size === 0 &&
            this.readyWaiters.length === 0 &&
            this.state !== 'ready',
          () => this.close(error)
        )
      }
      const timeout = setTimeout(() => {
        const pending = this.pendingRequests.get(requestId)
        if (!pending) {
          return
        }
        this.pendingRequests.delete(requestId)
        releaseRemoteRuntimePreparedRequest(pending)
        const error = remoteRuntimeTimeoutError()
        pending.reject(error)
        this.close(error)
      }, timeoutMs)
      this.pendingRequests.set(requestId, {
        resolve: (response) => {
          signal?.removeEventListener('abort', onAbort)
          resolve(response as RuntimeRpcResponse<TResult>)
        },
        reject: (error) => {
          signal?.removeEventListener('abort', onAbort)
          reject(error)
        },
        timeout,
        preparedRequest
      })
      signal?.addEventListener('abort', onAbort, { once: true })
      if (signal?.aborted) {
        onAbort()
        return
      }

      void this.ensureReady(signal).then(
        () => this.sendRequest(requestId, method, noteDispatched),
        (error) => this.rejectPendingRequest(requestId, toRemoteRuntimeRequestError(error))
      )
    })
  }

  /** Let in-flight requests finish, then close immediately once the socket goes idle. */
  closeWhenIdle(): void {
    this.closeAfterDrain = true
    if (this.pendingRequests.size === 0 && this.readyWaiters.length === 0) {
      this.close()
    }
  }

  close(error?: Error): void {
    this.closeAfterDrain = false
    const ws = this.ws
    const cleanup = this.socketCleanup
    this.ws = this.handshake = null
    this.socketCleanup = null
    this.state = 'closed'
    this.clearIdleCloseTimer()

    const closeError = error ?? remoteRuntimeUnavailableError()
    rejectRemoteRuntimeRequestReadyWaiters(this.readyWaiters, closeError)
    for (const requestId of this.pendingRequests.keys()) {
      this.rejectPendingRequest(requestId, closeError)
    }

    try {
      cleanup?.()
      ws?.close()
    } catch {
      // Best-effort shutdown for a cached remote control connection.
    }
  }

  private ensureReady(signal?: AbortSignal): Promise<void> {
    const ws = this.ws
    if (this.isReady()) {
      return Promise.resolve()
    }

    const promise = waitForRemoteRuntimeRequestReady(this.readyWaiters, signal)

    if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
      try {
        this.open()
      } catch (error) {
        this.close(toRemoteRuntimeRequestError(error))
      }
    }

    return promise
  }

  private open(): void {
    const opened = openRemoteRuntimeWebSocket(this.connection, {
      onClose: (ws) => {
        if (this.ws === ws) {
          this.close()
        }
      },
      onError: (ws, error) => {
        if (this.ws === ws) {
          this.close(error)
        }
      },
      onFrame: (ws, frame) => {
        if (this.ws === ws) {
          this.handleFrame(frame)
        }
      }
    })
    if (!opened.ok) {
      this.close(opened.error)
      return
    }
    this.ws = opened.socket.ws
    this.handshake = opened.socket.handshake
    this.socketCleanup = opened.socket.cleanup
    this.state = 'awaiting_ready'
  }

  private handleFrame(frame: sealedFrame.RemoteRuntimeSealedFrame): void {
    const handshake = this.handshake
    if (!handshake) {
      return
    }
    if (this.state === 'awaiting_ready') {
      this.handleReadyFrame(handshake, frame)
      return
    }
    const opened = sealedFrame.openSealedText(handshake, frame)
    if (opened.kind === 'failed') {
      this.close(invalidRemoteRuntimeResponseError(opened.message))
      return
    }
    const plaintext = opened.text

    if (this.state === 'awaiting_authenticated') {
      this.handleAuthenticatedFrame(handshake, plaintext)
      return
    }

    this.handleRpcFrame(plaintext)
  }

  private handleReadyFrame(
    handshake: PairedE2EEClientHandshake,
    frame: sealedFrame.RemoteRuntimeSealedFrame
  ): void {
    const error = remoteRuntimeReadyError(sealedFrame.acceptSealedReady(handshake, frame))
    if (error) {
      this.close(error)
      return
    }
    this.state = 'awaiting_authenticated'
    void sendRemoteRuntimeTokenAuth({
      handshake,
      credential: pairedRuntimeTokenCredential(this.connection),
      clientCapabilities: remoteRuntimeClientCapabilities(this.additionalClientCapabilities),
      stillAwaiting: () => this.handshake === handshake && this.state === 'awaiting_authenticated',
      send: (authFrame) => this.ws?.send(authFrame),
      fail: (error) => {
        if (this.handshake === handshake) {
          this.close(toRemoteRuntimeRequestError(error))
        }
      }
    })
  }

  private handleAuthenticatedFrame(handshake: PairedE2EEClientHandshake, plaintext: string): void {
    const error = remoteRuntimeAuthReplyError(handshake.classifyAuthReply(plaintext))
    if (error) {
      this.close(error)
      return
    }
    this.state = 'ready'
    resolveRemoteRuntimeRequestReadyWaiters(this.readyWaiters, this.onReady)
    this.scheduleIdleCloseIfUnused()
  }

  private handleRpcFrame(plaintext: string): void {
    const result = settleRemoteRuntimeRequestRpcFrame({
      plaintext,
      pendingRequests: this.pendingRequests
    })
    if (result.error) {
      this.close(result.error)
      return
    }
    if (result.resolved) {
      this.scheduleIdleCloseIfUnused()
    }
  }

  private sendRequest(
    requestId: string,
    method: string,
    noteDispatched?: (method: string, requestId: string) => void
  ): void {
    const pending = this.pendingRequests.get(requestId)
    const ws = this.ws
    const handshake = this.handshake
    if (!pending) {
      return
    }
    if (this.state !== 'ready' || !ws || ws.readyState !== WebSocket.OPEN || !handshake) {
      this.rejectPendingRequest(requestId, remoteRuntimeUnavailableError())
      return
    }
    const serializedRequest = takeRemoteRuntimePreparedRequest(pending)
    if (serializedRequest === null) {
      this.rejectPendingRequest(requestId, remoteRuntimeUnavailableError())
      return
    }
    try {
      ws.send(handshake.channel.sealText(serializedRequest))
      noteDispatched?.(method, requestId)
    } catch (error) {
      this.rejectPendingRequest(requestId, toRemoteRuntimeRequestError(error))
    }
  }

  private rejectPendingRequest(requestId: string, error: Error): void {
    const pending = this.pendingRequests.get(requestId)
    if (!pending) {
      return
    }
    this.pendingRequests.delete(requestId)
    clearTimeout(pending.timeout)
    releaseRemoteRuntimePreparedRequest(pending)
    pending.reject(error)
    this.scheduleIdleCloseIfUnused()
  }

  private scheduleIdleCloseIfUnused(): void {
    if (this.pendingRequests.size > 0 || this.readyWaiters.length > 0) {
      return
    }
    if (this.closeAfterDrain) {
      this.close()
      return
    }
    if (this.state !== 'ready') {
      return
    }
    this.clearIdleCloseTimer()
    this.idleCloseTimer = setTimeout(() => this.close(), IDLE_CLOSE_MS)
    this.idleCloseTimer.unref?.()
  }

  private clearIdleCloseTimer(): void {
    if (this.idleCloseTimer) {
      clearTimeout(this.idleCloseTimer)
      this.idleCloseTimer = null
    }
  }
}
