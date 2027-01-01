import { Agent, type ClientRequestArgs } from 'node:http'
import type { LookupFunction } from 'node:net'
import type { Duplex } from 'node:stream'
import WebSocket, { type ClientOptions } from 'ws'
import {
  firstNonEmptyEnv,
  normalizeNoProxyRules,
  normalizeProxyUrl,
  withDefaultHttpProxyScheme
} from '../network-proxy'
import { matchesProxyBypassRules } from '../proxy-bypass-rules'
import {
  invokeConnectError,
  isValidPort,
  openHttpConnectTunnel,
  parseExplicitPort,
  unbracketHost,
  type ConnectRequestOptions
} from './http-connect-tunnel'

export {
  formatHostForAuthority,
  invokeConnectError,
  targetTlsOptions,
  unbracketHost,
  type ConnectRequestOptions
} from './http-connect-tunnel'

const SECURE_PROXY_ENV_KEYS = ['https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY'] as const
const PLAIN_PROXY_ENV_KEYS = ['http_proxy', 'HTTP_PROXY', 'all_proxy', 'ALL_PROXY'] as const
const ALL_PROXY_ENV_KEYS = [...SECURE_PROXY_ENV_KEYS, 'http_proxy', 'HTTP_PROXY'] as const
const ALLOWED_TARGET_PROTOCOLS = new Set(['wss:', 'ws:', 'https:', 'http:'])

type WebSocketClientOptions = ClientOptions & ClientRequestArgs

/**
 * Node abandons each resolved address except the last after 250 ms by default, so on a slow link
 * a reachable IPv4 address is dropped and the dial ends on an IPv6 one that may go nowhere.
 */
export const WEBSOCKET_DIAL_OPTIONS = { autoSelectFamilyAttemptTimeout: 1000 } as const

export function resolveEnvProxyForUrl(
  targetUrl: string | URL,
  env: Record<string, string | undefined> = process.env
): { proxyUrl: URL; targetUrl: URL } | null {
  if (!firstNonEmptyEnv(env, ALL_PROXY_ENV_KEYS)) {
    return null
  }
  let parsedTarget: URL
  try {
    parsedTarget = targetUrl instanceof URL ? targetUrl : new URL(targetUrl)
  } catch {
    return null
  }
  if (!ALLOWED_TARGET_PROTOCOLS.has(parsedTarget.protocol)) {
    return null
  }
  const isSecure = parsedTarget.protocol === 'wss:' || parsedTarget.protocol === 'https:'
  const rawProxy = firstNonEmptyEnv(env, isSecure ? SECURE_PROXY_ENV_KEYS : PLAIN_PROXY_ENV_KEYS)
  if (!rawProxy) {
    return null
  }
  const normalized = normalizeProxyUrl(withDefaultHttpProxyScheme(rawProxy))
  if (!normalized.ok || !normalized.value) {
    return null
  }
  const proxyUrl = new URL(normalized.value)
  if (proxyUrl.protocol !== 'http:' && proxyUrl.protocol !== 'https:') {
    return null
  }
  const proxyPort = parseExplicitPort(proxyUrl.port, proxyUrl.protocol === 'https:' ? 443 : 80)
  if (!isValidPort(proxyPort)) {
    return null
  }
  const targetHost = unbracketHost(parsedTarget.hostname)
  const targetPort = parseExplicitPort(parsedTarget.port, isSecure ? 443 : 80)
  const rawNoProxy = env.no_proxy?.trim() || env.NO_PROXY?.trim() || ''
  const bypassRules = normalizeNoProxyRules(rawNoProxy)
  if (matchesProxyBypassRules({ host: targetHost, port: targetPort }, bypassRules, 'no-proxy')) {
    return null
  }
  return { proxyUrl, targetUrl: parsedTarget }
}

export const resolveEnvProxyUrlForWebSocket = (
  targetUrl: string | URL,
  env: Record<string, string | undefined> = process.env
): URL | null => resolveEnvProxyForUrl(targetUrl, env)?.proxyUrl ?? null

export class HttpConnectProxyAgent extends Agent {
  readonly protocol: 'http:' | 'https:'
  readonly defaultPort: 80 | 443
  private readonly proxyUrl: URL
  private readonly targetUrl: URL
  private readonly proxyLookup: LookupFunction | undefined
  private readonly pendingAborts = new Set<() => void>()
  private destroyed = false

  constructor(proxyUrl: URL, targetUrl: URL, proxyLookup?: LookupFunction) {
    super({ keepAlive: false, maxSockets: Infinity })
    this.proxyUrl = proxyUrl
    this.targetUrl = targetUrl
    this.proxyLookup = proxyLookup
    // Node's ClientRequest uses agent.protocol and agent.defaultPort when targetUrl omits a port.
    this.protocol =
      targetUrl.protocol === 'wss:' || targetUrl.protocol === 'https:' ? 'https:' : 'http:'
    this.defaultPort = this.protocol === 'https:' ? 443 : 80
  }

  override destroy(): void {
    this.destroyed = true
    const aborts = [...this.pendingAborts]
    this.pendingAborts.clear()
    for (const abort of aborts) {
      abort()
    }
    super.destroy()
  }

  override createConnection(
    options: ConnectRequestOptions,
    callback?: (err: Error | null, stream: Duplex) => void
  ): Duplex | null | undefined {
    if (!callback) {
      return undefined
    }
    if (this.destroyed) {
      invokeConnectError(callback, new Error('Proxy CONNECT aborted'))
      return undefined
    }
    const isSecure = options.protocol ? options.protocol === 'https:' : this.protocol === 'https:'
    const targetHost = unbracketHost(options.host || this.targetUrl.hostname)
    const defaultTargetPort = parseExplicitPort(this.targetUrl.port, isSecure ? 443 : 80)
    const targetPort = parseExplicitPort(options.port, defaultTargetPort)
    let done = false
    let cancel: () => void = () => undefined
    cancel = openHttpConnectTunnel(
      {
        proxyUrl: this.proxyUrl,
        isSecure,
        targetHost,
        targetPort,
        options,
        signal: options.connectSignal,
        timeoutMs: options.timeout,
        proxyLookup: this.proxyLookup
      },
      (err, stream) => {
        done = true
        this.pendingAborts.delete(cancel)
        callback(err, stream)
      }
    )
    if (!done) {
      this.pendingAborts.add(cancel)
    }
    return undefined
  }
}

export function createEnvProxiedWebSocket(
  url: string | URL,
  options?: WebSocketClientOptions,
  env: Record<string, string | undefined> = process.env
): WebSocket {
  if (options?.agent !== undefined) {
    // A socket closed while it dials has no connection to destroy yet, so it tells the agent.
    const closed = new AbortController()
    const dialOptions: ConnectRequestOptions = { connectSignal: closed.signal }
    const socket = new WebSocket(url, { ...options, ...dialOptions })
    socket.once('close', () => closed.abort())
    return socket
  }
  const resolved = resolveEnvProxyForUrl(url, env)
  if (!resolved) {
    return new WebSocket(url, { ...WEBSOCKET_DIAL_OPTIONS, ...options })
  }
  const agent = new HttpConnectProxyAgent(resolved.proxyUrl, resolved.targetUrl)
  const proxiedOptions: WebSocketClientOptions = { ...options, agent }
  try {
    const socket = new WebSocket(url, proxiedOptions)
    socket.once('close', () => {
      agent.destroy()
    })
    return socket
  } catch (error) {
    agent.destroy()
    throw error
  }
}
