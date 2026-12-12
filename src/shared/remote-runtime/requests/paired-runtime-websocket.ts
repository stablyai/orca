import WebSocket, { type ClientOptions } from 'ws'
import { isLoopbackAddress } from '../../network/loopback-address'
import {
  RoutedWebSocketAgent,
  type WebSocketProxyResolver
} from '../../network/websocket/routed-websocket-agent'

let agents: { plain: RoutedWebSocketAgent; secure: RoutedWebSocketAgent } | null = null

// Only desktop hosts install a resolver. The CLI and standalone runtimes keep their direct dials.
export function setPairedRuntimeProxyResolver(resolveProxy: WebSocketProxyResolver | null): void {
  agents = resolveProxy
    ? {
        plain: new RoutedWebSocketAgent({ secure: false, resolveProxy }),
        secure: new RoutedWebSocketAgent({ secure: true, resolveProxy })
      }
    : null
}

export function createPairedRuntimeWebSocket(endpoint: string, options: ClientOptions): WebSocket {
  if (!agents || options.agent !== undefined) {
    return new WebSocket(endpoint, options)
  }
  const { protocol, hostname } = new URL(endpoint)
  // SSH forwards and local runtimes only exist on this machine.
  if (isLoopbackAddress(hostname) || (protocol !== 'ws:' && protocol !== 'wss:')) {
    return new WebSocket(endpoint, options)
  }
  const agent = protocol === 'wss:' ? agents.secure : agents.plain
  // The agent is shared. Cancel only this socket's CONNECT if the dial ends early.
  const pending = new AbortController()
  const routedOptions = { ...options, agent, proxyConnectSignal: pending.signal }
  const socket = new WebSocket(endpoint, routedOptions)
  socket.once('close', () => pending.abort())
  return socket
}
