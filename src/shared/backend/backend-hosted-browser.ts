import type { BrowserHostLeaseAuthority } from '../browser/client-hosting/browser-client-host-protocol'
import type { BrowserNetworkExecutionHost } from '../browser/client-hosting/browser-network-execution-host'
import type { RuntimeRpcResponse } from '../remote-runtime/rpc/runtime-rpc-envelope'

export const HOSTED_BROWSER = 'runtime-control.hostedBrowser'
export const HOSTED_BROWSER_EVENT = 'runtime-stream.hostedBrowser'

export type HostedPageChange = [environmentId: string, page: string, held: boolean]
export type HostedPages = {
  clientId: string
  environments: { environmentId: string; pages: string[]; viewHost?: string }[]
}
export type HostedServer = { environmentId: string; pairingRevision: number }
export type HostedCall = { id: string } & (
  | ({
      op: 'lease'
      params: unknown
      timeoutMs: number
      clientCapabilities?: readonly string[]
    } & HostedServer)
  | ({
      op: 'route'
      lease: BrowserHostLeaseAuthority
      executionHost: BrowserNetworkExecutionHost
      port?: number
    } & HostedServer)
  | { op: 'request'; method: string; params: unknown; timeoutMs: number; idlePassive?: boolean }
  | { op: 'suspend' | 'reconnect' | 'close' }
)

export type HostedEvent = { id: string } & (
  | { op: 'response'; response: RuntimeRpcResponse<unknown> }
  | { op: 'error'; code: string; message: string }
  | { op: 'closed'; code?: number; reason?: string }
  | { op: 'unavailable'; message: string }
)
