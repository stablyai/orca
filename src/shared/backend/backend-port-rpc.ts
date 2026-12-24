import { BackendRequestSchema } from './backend-service-contract'
import { RuntimeRpcEnvelopeSchema } from '../remote-runtime/rpc/runtime-rpc-envelope'
import {
  BackendPortRpcCore,
  type BackendPort,
  type BackendPortRpcCoreOptions,
  type BackendPortRpcValidator
} from './backend-port-rpc-core'

export {
  defaultBackendRpcChannel,
  type BackendChannelLimits,
  type BackendPort,
  type BackendPortRpcCallOptions,
  type BackendPortRpcOptions,
  type BackendPortRpcValidator
} from './backend-port-rpc-core'

const zodBackendPortRpcValidator: BackendPortRpcValidator = {
  parseResponse(message: unknown) {
    const parsed = RuntimeRpcEnvelopeSchema.safeParse(message)
    return parsed.success ? parsed.data : null
  },
  parseRequest(message: unknown) {
    const parsed = BackendRequestSchema.safeParse(message)
    return parsed.success ? parsed.data : null
  }
}

/** Server/main BackendPortRpc with full Zod envelope and request validation. */
export class BackendPortRpc extends BackendPortRpcCore {
  constructor(
    port: BackendPort,
    incarnation: string,
    invoke: (method: string, params: unknown, signal: AbortSignal) => Promise<unknown>,
    onDisconnect?: () => void,
    peerIncarnation?: string,
    options?: BackendPortRpcCoreOptions
  ) {
    super(port, incarnation, invoke, onDisconnect, peerIncarnation, {
      ...options,
      validator: options?.validator ?? zodBackendPortRpcValidator
    })
  }
}
