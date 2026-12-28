import type { RemoteRuntimeClientError } from '../remote-runtime-client-error'
import type { RuntimeCapability } from '../protocol/protocol-version'
import type { RuntimeOrchestrationEnvelope, RuntimeRpcResponse } from '../rpc/runtime-rpc-envelope'
import type { RemoteRuntimeSocketLivenessOptions } from '../remote-runtime-socket-liveness'
import type {
  RemoteRuntimeOutboundMemoryBudget,
  RemoteRuntimeOutboundQueueOptions
} from './remote-runtime-subscription-outbound'

export type RemoteRuntimeTransportSubscription = {
  requestId: string
  close: () => void
  sendBinary: (bytes: Uint8Array<ArrayBufferLike>) => boolean
  /** Bytes the socket has received, counting messages still arriving. */
  bytesReceived?: () => number | undefined
  sendRequest?: (
    method: string,
    params: unknown,
    timeoutMs: number,
    /** Background traffic: a host whose socket is passive doesn't count it as use. */
    idlePassive?: boolean
  ) => Promise<RuntimeRpcResponse<unknown>>
}

export type RemoteRuntimeTransportSubscriptionCallbacks<TResult = unknown> = {
  onResponse: (response: RuntimeRpcResponse<TResult>) => void
  onBinary?: (bytes: Uint8Array<ArrayBufferLike>) => void
  onError: (error: RemoteRuntimeClientError) => void
  /** `closeCode` and `closeReason`: the socket's close frame, when the server closed it. */
  onClose?: (closeCode?: number, closeReason?: string) => void
}

export type RemoteRuntimeSubscriptionOptions = RemoteRuntimeSocketLivenessOptions & {
  signal?: AbortSignal
  clientCapabilities?: readonly RuntimeCapability[]
  /** Optional orchestration / relayed-host routing envelope (e.g. executionHost for relayed WSL). */
  envelope?: RuntimeOrchestrationEnvelope
  /** Optional preflight run on the same authenticated subscription socket before the subscribe request is sent. */
  beforeSubscribe?: (
    sendRequest: (
      method: string,
      params: unknown,
      timeoutMs: number
    ) => Promise<RuntimeRpcResponse<unknown>>
  ) => Promise<void>
  /** Background traffic (a poll): a host whose socket is passive doesn't count it as use. */
  idlePassive?: boolean
  perMessageDeflate?: boolean
  outboundQueue?: RemoteRuntimeOutboundQueueOptions
  outboundMemoryBudget?: RemoteRuntimeOutboundMemoryBudget
  // Override to test ordering against the subscription-start timeout without production waits.
  connectTimeoutMs?: number
}
