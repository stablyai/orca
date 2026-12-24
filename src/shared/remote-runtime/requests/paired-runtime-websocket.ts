import WebSocket, { type ClientOptions } from 'ws'
import { isLoopbackAddress } from '../../network/loopback-address'
import {
  RoutedWebSocketAgent,
  type WebSocketRoute
} from '../../network/websocket/routed-websocket-agent'

type PairedRuntimeProxyResolver = (
  target: URL,
  environmentId?: string
) => Promise<WebSocketRoute | null>

let resolver: PairedRuntimeProxyResolver | null = null
const MAX_AGENT_PAIRS = 64
type AgentPair = { plain: RoutedWebSocketAgent; secure: RoutedWebSocketAgent }
const agents = new Map<string | undefined, AgentPair>()

// Only desktop hosts install a resolver. The CLI and standalone runtimes keep their direct dials.
export function setPairedRuntimeProxyResolver(
  resolveProxy: PairedRuntimeProxyResolver | null
): void {
  resolver = resolveProxy
  agents.clear()
}

export function createPairedRuntimeWebSocket(
  endpoint: string,
  options: ClientOptions,
  environmentId?: string
): WebSocket {
  const resolveProxy = resolver
  if (!resolveProxy || options.agent !== undefined) {
    return new WebSocket(endpoint, options)
  }
  const { protocol, hostname } = new URL(endpoint)
  // SSH forwards and local runtimes only exist on this machine.
  if (isLoopbackAddress(hostname) || (protocol !== 'ws:' && protocol !== 'wss:')) {
    return new WebSocket(endpoint, options)
  }
  let pair = agents.get(environmentId)
  if (!pair) {
    const resolve = (target: URL) => resolveProxy(target, environmentId)
    pair = {
      plain: new RoutedWebSocketAgent({ secure: false, resolveProxy: resolve }),
      secure: new RoutedWebSocketAgent({ secure: true, resolveProxy: resolve })
    }
  }
  agents.delete(environmentId)
  agents.set(environmentId, pair)
  if (agents.size > MAX_AGENT_PAIRS) {
    agents.delete(agents.keys().next().value)
  }
  const agent = protocol === 'wss:' ? pair.secure : pair.plain
  // Connections share an agent only within their saved environment.
  const pending = new AbortController()
  const routedOptions = { ...options, agent, proxyConnectSignal: pending.signal }
  const socket = new WebSocket(endpoint, routedOptions)
  socket.once('close', () => pending.abort())
  return socket
}
