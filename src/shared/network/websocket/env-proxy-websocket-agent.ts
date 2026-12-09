import { Agent, request as httpRequest, type ClientRequestArgs } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import { PassThrough, type Duplex } from 'node:stream'
import { connect as tlsConnect, type ConnectionOptions as TlsConnectionOptions } from 'node:tls'
import WebSocket, { type ClientOptions } from 'ws'
import { unrefTimer } from '../../timers/unref-timer'
import {
  normalizeProxyBypassRules,
  normalizeProxyUrl,
  withDefaultHttpProxyScheme
} from '../network-proxy'
import { matchesProxyBypassRules } from '../proxy-bypass-rules'

const DEFAULT_PROXY_CONNECT_TIMEOUT_MS = 15_000
const SECURE_PROXY_ENV_KEYS = ['https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY'] as const
const PLAIN_PROXY_ENV_KEYS = ['http_proxy', 'HTTP_PROXY', 'all_proxy', 'ALL_PROXY'] as const
const ALL_PROXY_ENV_KEYS = [...SECURE_PROXY_ENV_KEYS, 'http_proxy', 'HTTP_PROXY'] as const
const ALLOWED_TARGET_PROTOCOLS = new Set(['wss:', 'ws:', 'https:', 'http:'])

type WebSocketClientOptions = ClientOptions & ClientRequestArgs

export type ConnectRequestOptions = ClientRequestArgs & {
  servername?: string
  rejectUnauthorized?: boolean
  ca?: TlsConnectionOptions['ca']
  cert?: TlsConnectionOptions['cert']
  key?: TlsConnectionOptions['key']
  passphrase?: TlsConnectionOptions['passphrase']
  pfx?: TlsConnectionOptions['pfx']
  checkServerIdentity?: TlsConnectionOptions['checkServerIdentity']
}

// @types/node requires a Duplex second arg even though Node's Agent ignores it when err is non-null.
export function invokeConnectError(
  callback: (err: Error | null, stream: Duplex) => void,
  error: Error
): void {
  const closed = new PassThrough()
  closed.destroy()
  callback(error, closed)
}

const TARGET_TLS_KEYS = ['ca', 'cert', 'key', 'passphrase', 'pfx', 'checkServerIdentity'] as const

/** Certificate options the WebSocket caller set for the target, verifying by default. */
export function targetTlsOptions(options: ConnectRequestOptions): TlsConnectionOptions {
  const set = TARGET_TLS_KEYS.filter((key) => options[key] !== undefined)
  return {
    rejectUnauthorized: options.rejectUnauthorized ?? true,
    ...Object.fromEntries(set.map((key) => [key, options[key]]))
  }
}

export function unbracketHost(host: string): string {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
}

export function formatHostForAuthority(host: string): string {
  return isIP(host) === 6 ? `[${host}]` : host
}

function parseExplicitPort(
  rawPort: string | number | null | undefined,
  defaultPort: number
): number {
  return rawPort === undefined || rawPort === null || rawPort === '' ? defaultPort : Number(rawPort)
}

function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535
}

function decodeCredential(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function buildProxyAuthorizationHeader(proxyUrl: URL): string | null {
  if (!proxyUrl.username && !proxyUrl.password) {
    return null
  }
  const credentials = `${decodeCredential(proxyUrl.username)}:${decodeCredential(proxyUrl.password)}`
  return `Basic ${Buffer.from(credentials).toString('base64')}`
}

function firstNonEmptyEnv(
  env: Record<string, string | undefined>,
  keys: readonly string[]
): string | null {
  for (const key of keys) {
    const value = env[key]?.trim()
    if (value) {
      return value
    }
  }
  return null
}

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
  const bypassRules = normalizeProxyBypassRules(rawNoProxy.replace(/\s+/g, ','))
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
  private abortPending: (() => void) | null = null
  private destroyed = false

  constructor(proxyUrl: URL, targetUrl: URL) {
    super({ keepAlive: false, maxSockets: Infinity })
    this.proxyUrl = proxyUrl
    this.targetUrl = targetUrl
    // Node's ClientRequest uses agent.protocol and agent.defaultPort when targetUrl omits a port.
    this.protocol =
      targetUrl.protocol === 'wss:' || targetUrl.protocol === 'https:' ? 'https:' : 'http:'
    this.defaultPort = this.protocol === 'https:' ? 443 : 80
  }

  override destroy(): void {
    this.destroyed = true
    const abort = this.abortPending
    this.abortPending = null
    abort?.()
    super.destroy()
  }

  override createConnection(
    options: ConnectRequestOptions,
    callback?: (err: Error | null, stream: Duplex) => void
  ): Duplex | null | undefined {
    if (!callback) {
      return undefined
    }
    const isSecure = options.protocol ? options.protocol === 'https:' : this.protocol === 'https:'
    const targetHost = unbracketHost(options.host || this.targetUrl.hostname)
    const defaultTargetPort = parseExplicitPort(this.targetUrl.port, isSecure ? 443 : 80)
    const targetPort = parseExplicitPort(options.port, defaultTargetPort)
    if (!targetHost || /[\s\r\n]/.test(targetHost) || !isValidPort(targetPort)) {
      invokeConnectError(callback, new Error('Invalid WebSocket proxy target'))
      return undefined
    }
    if (this.destroyed) {
      invokeConnectError(callback, new Error('Proxy CONNECT aborted'))
      return undefined
    }

    const proxyHost = unbracketHost(this.proxyUrl.hostname)
    const proxyPort = parseExplicitPort(
      this.proxyUrl.port,
      this.proxyUrl.protocol === 'https:' ? 443 : 80
    )
    const proxyDisplay = `${formatHostForAuthority(proxyHost)}:${proxyPort}`
    const authority = `${formatHostForAuthority(targetHost)}:${targetPort}`
    const headers: Record<string, string> = { Host: authority }
    const proxyAuth = buildProxyAuthorizationHeader(this.proxyUrl)
    if (proxyAuth) {
      headers['Proxy-Authorization'] = proxyAuth
    }
    // agent: false prevents recursive proxying under NODE_USE_ENV_PROXY=1; servername targets the proxy, not Host.
    const requestOptions = {
      host: proxyHost,
      port: proxyPort,
      method: 'CONNECT',
      path: authority,
      headers,
      agent: false
    }
    const proxyRequest =
      this.proxyUrl.protocol === 'https:'
        ? httpsRequest({ ...requestOptions, servername: isIP(proxyHost) ? '' : proxyHost })
        : httpRequest(requestOptions)

    let settled = false
    const timeoutMs =
      typeof options.timeout === 'number' && Number.isFinite(options.timeout) && options.timeout > 0
        ? options.timeout
        : DEFAULT_PROXY_CONNECT_TIMEOUT_MS

    const fail = (error: Error, socket?: Duplex): void => {
      if (settled) {
        socket?.destroy()
        return
      }
      settled = true
      clearTimeout(timer)
      this.abortPending = null
      socket?.destroy()
      proxyRequest.destroy()
      invokeConnectError(callback, error)
    }

    const timer = setTimeout(() => {
      fail(new Error(`Proxy CONNECT handshake timed out after ${timeoutMs}ms`))
    }, timeoutMs)
    unrefTimer(timer)
    this.abortPending = () => fail(new Error('Proxy CONNECT aborted'))

    proxyRequest.once('connect', (response, socket, head) => {
      if (settled) {
        socket.destroy()
        return
      }
      if (response.statusCode !== 200) {
        fail(
          new Error(
            `Proxy CONNECT to ${authority} via ${proxyDisplay} rejected with status ${response.statusCode ?? 'unknown'}`
          ),
          socket
        )
        return
      }
      if (socket.destroyed) {
        fail(new Error('Proxy CONNECT socket closed before tunnel became ready'), socket)
        return
      }
      settled = true
      clearTimeout(timer)
      this.abortPending = null
      // Clear any handshake timeout before handing the socket to the upgraded WebSocket.
      socket.setTimeout(0)
      if (head.length > 0) {
        socket.unshift(head)
      }
      if (!isSecure) {
        callback(null, socket)
        return
      }
      const rawServername =
        typeof options.servername === 'string' && options.servername.length > 0
          ? options.servername
          : targetHost
      let tlsSocket: Duplex
      try {
        tlsSocket = tlsConnect({
          socket,
          // Pass host so IP-literal targets verify against their IP SAN instead of falling back to localhost.
          host: targetHost,
          servername: isIP(rawServername) ? '' : rawServername,
          ...targetTlsOptions(options)
        })
      } catch (error) {
        socket.destroy()
        invokeConnectError(callback, error instanceof Error ? error : new Error(String(error)))
        return
      }
      callback(null, tlsSocket)
    })

    proxyRequest.on('error', (error) => {
      fail(error)
    })

    proxyRequest.end()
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
