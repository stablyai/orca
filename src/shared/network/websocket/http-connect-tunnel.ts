import { request as httpRequest, type ClientRequestArgs } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP, type LookupFunction } from 'node:net'
import { PassThrough, type Duplex } from 'node:stream'
import { connect as tlsConnect, type ConnectionOptions as TlsConnectionOptions } from 'node:tls'
import { unrefTimer } from '../../timers/unref-timer'
import {
  dialSignal,
  dialWithSystemTrust,
  mayUseSystemTrust,
  SystemTrustHttpsAgent,
  whenSecure
} from '../system-trust-fallback'
import { decodeURIComponentOrOriginal } from '../../text/lenient-uri-decoding'

const DEFAULT_PROXY_CONNECT_TIMEOUT_MS = 15_000
const TARGET_TLS_KEYS = ['ca', 'cert', 'key', 'passphrase', 'pfx', 'checkServerIdentity'] as const

export type ConnectRequestOptions = ClientRequestArgs & {
  servername?: string
  connectSignal?: AbortSignal
  rejectUnauthorized?: boolean
  ca?: TlsConnectionOptions['ca']
  cert?: TlsConnectionOptions['cert']
  key?: TlsConnectionOptions['key']
  passphrase?: TlsConnectionOptions['passphrase']
  pfx?: TlsConnectionOptions['pfx']
  checkServerIdentity?: TlsConnectionOptions['checkServerIdentity']
}

type HttpConnectTunnelParams = {
  proxyUrl: URL
  isSecure: boolean
  targetHost: string
  targetPort: number
  options: ConnectRequestOptions
  proxyCa?: TlsConnectionOptions['ca']
  /** Resolves the proxy's hostname; Node's dns.lookup when unset. */
  proxyLookup?: LookupFunction
  timeoutMs?: number
  signal?: AbortSignal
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

/** Certificate options the caller set for the target, verifying by default. */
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

export function parseExplicitPort(
  rawPort: string | number | null | undefined,
  defaultPort: number
): number {
  return rawPort === undefined || rawPort === null || rawPort === '' ? defaultPort : Number(rawPort)
}

export function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535
}

export function buildProxyAuthorizationHeader(proxyUrl: URL): string | null {
  if (!proxyUrl.username && !proxyUrl.password) {
    return null
  }
  const credentials = `${decodeURIComponentOrOriginal(proxyUrl.username)}:${decodeURIComponentOrOriginal(proxyUrl.password)}`
  return `Basic ${Buffer.from(credentials).toString('base64')}`
}

function connectTarget(
  { targetHost, options }: HttpConnectTunnelParams,
  socket: Duplex,
  trust?: Pick<TlsConnectionOptions, 'secureContext'>
): ReturnType<typeof tlsConnect> {
  const servername = options.servername || targetHost
  return tlsConnect({
    socket,
    // Pass host so IP-literal targets verify against their IP SAN instead of falling back to localhost.
    host: targetHost,
    servername: isIP(servername) ? '' : servername,
    ...targetTlsOptions(options),
    ...trust
  })
}

export function openHttpConnectTunnel(
  params: HttpConnectTunnelParams,
  callback: (err: Error | null, stream: Duplex) => void
): () => void {
  if (!params.isSecure || !mayUseSystemTrust(params.options)) {
    return openTunnel(params, callback)
  }
  const cancel = new AbortController()
  const connectSignal = params.signal ?? params.options.connectSignal
  const signal = dialSignal({ connectSignal, timeout: params.timeoutMs }, cancel.signal)
  dialWithSystemTrust<Duplex>((secureContext, done, fail) => {
    // Only the target's own certificate is tried again: the proxy's had its second try in there.
    openTunnel({ ...params, isSecure: false, signal }, (error, socket) =>
      error
        ? fail(error, socket)
        : whenSecure(connectTarget(params, socket, { secureContext }), done, signal)
    )
  }, callback)
  return () => cancel.abort()
}

function openTunnel(
  params: HttpConnectTunnelParams,
  callback: (err: Error | null, stream: Duplex) => void
): () => void {
  const { proxyUrl, isSecure, targetHost, targetPort, signal } = params
  if (!targetHost || /[\s\r\n]/.test(targetHost) || !isValidPort(targetPort)) {
    invokeConnectError(callback, new Error('Invalid proxy target'))
    return () => undefined
  }
  if (signal?.aborted) {
    invokeConnectError(callback, new Error('Proxy CONNECT aborted'))
    return () => undefined
  }

  const proxyHost = unbracketHost(proxyUrl.hostname)
  const proxyPort = parseExplicitPort(proxyUrl.port, proxyUrl.protocol === 'https:' ? 443 : 80)
  const proxyDisplay = `${formatHostForAuthority(proxyHost)}:${proxyPort}`
  const authority = `${formatHostForAuthority(targetHost)}:${targetPort}`
  const headers: Record<string, string> = { Host: authority }
  const proxyAuth = buildProxyAuthorizationHeader(proxyUrl)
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
    agent: false,
    lookup: params.proxyLookup
  }
  const proxyAgent = new SystemTrustHttpsAgent()
  const proxyRequest =
    proxyUrl.protocol === 'https:'
      ? httpsRequest({
          ...requestOptions,
          agent: proxyAgent,
          servername: isIP(proxyHost) ? '' : proxyHost,
          ...(params.proxyCa !== undefined ? { ca: params.proxyCa } : {})
        })
      : httpRequest(requestOptions)

  let settled = false
  const timeoutMs =
    typeof params.timeoutMs === 'number' &&
    Number.isFinite(params.timeoutMs) &&
    params.timeoutMs > 0
      ? params.timeoutMs
      : DEFAULT_PROXY_CONNECT_TIMEOUT_MS

  const onSignalAbort = (): void => {
    fail(new Error('Proxy CONNECT aborted'))
  }
  const fail = (error: Error, socket?: Duplex): void => {
    if (settled) {
      socket?.destroy()
      return
    }
    settled = true
    clearTimeout(timer)
    signal?.removeEventListener('abort', onSignalAbort)
    socket?.destroy()
    proxyRequest.destroy()
    proxyAgent.destroy()
    invokeConnectError(callback, error)
  }

  const timer = setTimeout(() => {
    fail(new Error(`Proxy CONNECT handshake timed out after ${timeoutMs}ms`))
  }, timeoutMs)
  unrefTimer(timer)
  signal?.addEventListener('abort', onSignalAbort, { once: true })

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
    signal?.removeEventListener('abort', onSignalAbort)
    // Clear any handshake timeout before handing the socket to the upgraded stream.
    socket.setTimeout(0)
    if (head.length > 0) {
      socket.unshift(head)
    }
    if (!isSecure) {
      callback(null, socket)
      return
    }
    let tlsSocket: Duplex
    try {
      tlsSocket = connectTarget(params, socket)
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
  return () => fail(new Error('Proxy CONNECT aborted'))
}
