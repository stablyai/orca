import type { BrowserHostLeaseAuthority } from '../browser/client-hosting/browser-client-host-protocol'
import type { BrowserNetworkExecutionHost } from '../browser/client-hosting/browser-network-execution-host'
import type { RuntimeRpcResponse } from '../remote-runtime/rpc/runtime-rpc-envelope'

export const HOSTED_BROWSER = 'runtime-control.hostedBrowser'
export const HOSTED_BROWSER_EVENT = 'runtime-stream.hostedBrowser'

export type HostedPages = {
  clientId: string
  environments: { environmentId: string; pages: string[]; viewHost?: string }[]
}
export type HostedServer = { environmentId: string; pairingRevision: number }
export type HostedRoute =
  | { op: 'sshRoute'; targetId: string; port?: number }
  | ({
      op: 'route'
      lease: BrowserHostLeaseAuthority
      executionHost: BrowserNetworkExecutionHost
      port?: number
    } & HostedServer)
export type HostedCall = { id: string } & (
  | ({
      op: 'lease'
      params: unknown
      timeoutMs: number
      clientCapabilities?: readonly string[]
    } & HostedServer)
  | { op: 'bridge'; environmentId: string }
  | HostedRoute
  | { op: 'request'; method: string; params: unknown; timeoutMs: number; idlePassive?: boolean }
  | { op: 'probe' | 'suspend' | 'reconnect' | 'close' }
)

export type HostedEvent = { id: string } & (
  | { op: 'response'; response: RuntimeRpcResponse<unknown> }
  | { op: 'error'; code: string; message: string }
  | { op: 'closed'; code?: number; reason?: string }
  | { op: 'unavailable'; message: string }
)

export type HostedBridgeCandidate = {
  environmentId: string
  targetId: string
  hostLabel: string
  canDisallow: boolean
}

export type BrowserAutomationCall = {
  commandId: string
  method: string
  params: Record<string, unknown>
  agent: boolean
}

export type HostedBrowserQuery =
  | HostedBridgeQuery
  | ({ op: 'pageAutomation' } & BrowserAutomationCall)
export type HostedBridgeQuery =
  | {
      op: 'bridgeDispatch'
      commandId: string
      workspaceId: string
      controller: { environmentId: string; targetId: string; hostLabel: string }
      method: string
      params: Record<string, unknown>
    }
  | { op: 'bridgePage'; page: string }
  | { op: 'bridgeNotice'; targetId: string }
  | { op: 'bridgeDisallow'; targetId: string }
  | { op: 'candidates'; stopped: string[]; revision: number }
  | { op: 'bridgeSupport'; environmentId: string }

export type HostedBridgeEvent =
  | { op: 'bridgeReconcile' }
  | { op: 'bridgeReset'; environmentId: string }
  | { op: 'bridgeAllowed'; targetId: string; revision: number }
