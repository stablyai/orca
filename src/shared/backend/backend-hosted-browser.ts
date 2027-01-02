import type { BrowserHostLeaseAuthority } from '../browser/client-hosting/browser-client-host-protocol'
import type { BrowserNetworkExecutionHost } from '../browser/client-hosting/browser-network-execution-host'
import type { RuntimeRpcResponse } from '../remote-runtime/rpc/runtime-rpc-envelope'

export const HOSTED_BROWSER = 'runtime-control.hostedBrowser'
export const HOSTED_BROWSER_EVENT = 'runtime-stream.hostedBrowser'

export type HostedPage = { page: string; held: boolean }
export type HostedServer = { environmentId: string; pairingRevision: number }
export type HostedChange = { op: 'change'; environmentId: string; page?: string; held?: boolean }
export type HostedSshRouteReply =
  | { host: '127.0.0.1'; port: number; certificate: string }
  | { gone: true }
export type HostedCall = { id: string } & (
  | ({
      op: 'lease'
      heldPages: string[]
      params: unknown
      timeoutMs: number
      clientCapabilities?: readonly string[]
    } & HostedServer)
  | ({
      op: 'route'
      lease: BrowserHostLeaseAuthority
      executionHost: BrowserNetworkExecutionHost
    } & HostedServer)
  | { op: 'sshRoute'; targetId: string }
  | { op: 'bridge'; environmentId: string }
  | {
      op: 'request'
      membership?: HostedPage
      method: string
      params: unknown
      timeoutMs: number
      idlePassive?: boolean
    }
  | { op: 'close' | 'suspend' | 'probe' }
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
  canDisallow?: boolean
}

type HostedBridgeStopSnapshot = {
  stopped: [string, number][]
  revision: number
}

export type HostedBridgeQuery =
  | ({ op: 'candidates' } & HostedBridgeStopSnapshot)
  | { op: 'bridgeSupport'; environmentId: string }
  | {
      op: 'bridgeDispatch'
      commandId: string
      workspaceId: string
      controller: { environmentId: string; targetId: string; hostLabel: string }
      method: string
      params: Record<string, unknown>
    }
  | { op: 'bridgePage'; environmentId: string; targetId: string; page: string }
  | { op: 'bridgeNotice'; targetId: string }
  | { op: 'bridgeDisallow'; targetId: string }

export type HostedBridgeEvent =
  | { op: 'bridgeReconcile' }
  | { op: 'bridgeReset'; environmentId: string }
  | { op: 'bridgeAllowed'; targetId: string; revision: number }
