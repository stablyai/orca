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
  buildProxyAuthorizationHeader,
  formatHostForAuthority,
  invokeConnectError,
  openHttpConnectTunnel,
  targetTlsOptions,
  unbracketHost,
  type ConnectRequestOptions,
  type HttpConnectTunnelParams
} from './http-connect-tunnel'

const SCHEME_SECURE_PROXY_ENV_KEYS = ['https_proxy', 'HTTPS_PROXY'] as const
const SCHEME_PLAIN_PROXY_ENV_KEYS = ['http_proxy', 'HTTP_PROXY'] as const
const ALL_PROXY_ONLY_ENV_KEYS = ['all_proxy', 'ALL_PROXY'] as const
const ALL_PROXY_ENV_KEYS = [
  ...SCHEME_SECURE_PROXY_ENV_KEYS,
  ...SCHEME_PLAIN_PROXY_ENV_KEYS,
  ...ALL_PROXY_ONLY_ENV_KEYS
] as const
const ALLOWED_TARGET_PROTOCOLS = new Set(['wss:', 'ws:', 'https:', 'http:'])

type WebSocketClientOptions = ClientOptions & ClientRequestArgs

export type EnvProxyResolution =
  | { kind: 'proxy'; proxyUrl: URL; targetUrl: URL }
  | { kind: 'direct' }
  | { kind: 'unusable'; reason: string }

export function resolveEnvProxyDecisionForUrl(
  targetUrl: string | URL,
  env: Record<string, string | undefined> = process.env
): EnvProxyResolution {
  if (!firstNonEmptyEnv(env, ALL_PROXY_ENV_KEYS)) {
    return { kind: 'direct' }
  }
  let parsedTarget: URL
  try {
    parsedTarget = targetUrl instanceof URL ? targetUrl : new URL(targetUrl)
  } catch {
    return { kind: 'direct' }
  }
  if (!ALLOWED_TARGET_PROTOCOLS.has(parsedTarget.protocol)) {
    return { kind: 'direct' }
  }
  const isSecure = parsedTarget.protocol === 'wss:' || parsedTarget.protocol === 'https:'
  const schemeProxy = firstNonEmptyEnv(
    env,
    isSecure ? SCHEME_SECURE_PROXY_ENV_KEYS : SCHEME_PLAIN_PROXY_ENV_KEYS
  )
  const rawProxy = schemeProxy ?? firstNonEmptyEnv(env, ALL_PROXY_ONLY_ENV_KEYS)
  if (!rawProxy) {
    return { kind: 'direct' }
  }
  const targetHost = unbracketHost(parsedTarget.hostname)
  const targetPort = parseExplicitPort(parsedTarget.port, isSecure ? 443 : 80)
  const rawNoProxy = env.no_proxy?.trim() || env.NO_PROXY?.trim() || ''
  const bypassRules = normalizeNoProxyRules(rawNoProxy)
  if (matchesProxyBypassRules({ host: targetHost, port: targetPort }, bypassRules, 'no-proxy')) {
    return { kind: 'direct' }
  }
  const normalized = normalizeProxyUrl(withDefaultHttpProxyScheme(rawProxy))
  if (!normalized.ok || !normalized.value) {
    // Only scheme-specific HTTPS_PROXY/HTTP_PROXY fail closed as Bun's fetch refuses them; unusable ALL_PROXY stays direct.
    return schemeProxy
      ? { kind: 'unusable', reason: normalized.message || 'Proxy settings are invalid' }
      : { kind: 'direct' }
  }
  const proxyUrl = new URL(normalized.value)
  if (proxyUrl.protocol !== 'http:' && proxyUrl.protocol !== 'https:') {
    return schemeProxy
      ? {
          kind: 'unusable',
          reason: `Unsupported proxy protocol for headless fetch: ${proxyUrl.protocol}`
        }
      : { kind: 'direct' }
  }
  const proxyPort = parseExplicitPort(proxyUrl.port, proxyUrl.protocol === 'https:' ? 443 : 80)
  if (!isValidPort(proxyPort)) {
    return schemeProxy
      ? { kind: 'unusable', reason: 'Proxy settings are invalid' }
      : { kind: 'direct' }
  }
  return { kind: 'proxy', proxyUrl, targetUrl: parsedTarget }
}

export function resolveEnvProxyForUrl(
  targetUrl: string | URL,
  env: Record<string, string | undefined> = process.env
): { proxyUrl: URL; targetUrl: URL } | null {
  const decision = resolveEnvProxyDecisionForUrl(targetUrl, env)
  return decision.kind === 'proxy'
    ? { proxyUrl: decision.proxyUrl, targetUrl: decision.targetUrl }
    : null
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
    return new WebSocket(url, options)
  }
  const resolved = resolveEnvProxyForUrl(url, env)
  if (!resolved) {
    return new WebSocket(url, options)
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
