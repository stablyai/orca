import { Agent } from 'node:http'
import { connect as netConnect, isIP, type LookupFunction } from 'node:net'
import type { Duplex } from 'node:stream'
import { connect as tlsConnect, type SecureContext } from 'node:tls'
import {
  formatHostForAuthority,
  HttpConnectProxyAgent,
  invokeConnectError,
  targetTlsOptions,
  unbracketHost,
  WEBSOCKET_DIAL_OPTIONS,
  type ConnectRequestOptions
} from './env-proxy-websocket-agent'
import { toError } from '../../errors/to-error'

const MAX_CACHED_TLS_SESSIONS = 16
// Inside the relay's control (15 s) and data (10 s) dial deadlines, with room left to go direct.
const FALLBACK_TUNNEL_BUDGET_MS = 3_000
const FAILED_PROXY_SKIP_MS = 5 * 60_000
// How long a fallback route's tunnel may keep racing the direct dial (the proxy CONNECT default).
const FALLBACK_TUNNEL_MAX_MS = 15_000

/**
 * A resumed session skips certificate checks, so, like https.Agent, sessions are only shared between
 * dials that verify the same way; dials with client certificates or custom checks never resume.
 */
function tlsSessionKey(
  options: ConnectRequestOptions,
  host: string,
  port: number,
  servername: string
): string | null {
  if (
    options.cert !== undefined ||
    options.key !== undefined ||
    options.pfx !== undefined ||
    options.checkServerIdentity !== undefined
  ) {
    return null
  }
  const verify = options.rejectUnauthorized === false ? 'noverify' : 'verify'
  return [formatHostForAuthority(host), port, servername, verify, String(options.ca ?? '')].join(
    '\0'
  )
}

/**
 * The route for one dial: null dials directly. A proxy route tunnels over HTTP CONNECT; with
 * `directFallback` a tunnel that fails (refused, a 407 login, a TLS handshake that does not
 * complete through it) dials directly instead, for routes the host never used to take.
 */
export type WebSocketRoute = { proxy: URL; directFallback: boolean }
export type WebSocketProxyResolver = (target: URL) => Promise<WebSocketRoute | null>

/** A context replaces the dial's own credentials, so dials that bring any keep them. */
function withTrust(
  options: ConnectRequestOptions,
  secureContext: SecureContext | undefined
): ConnectRequestOptions {
  const bringsCredentials = [options.ca, options.cert, options.key, options.pfx].some(
    (value) => value !== undefined
  )
  return secureContext && !bringsCredentials ? { ...options, secureContext } : options
}

type ConnectCallback = (err: Error | null, stream: Duplex) => void

/**
 * A long-lived WebSocket agent that picks each connection's route as it opens, so sockets follow
 * proxy changes without being rebuilt. Direct TLS dials resume the previous session to the same
 * target, like https.Agent.
 */
export class RoutedWebSocketAgent extends Agent {
  readonly protocol: 'http:' | 'https:'
  private readonly resolveProxy: WebSocketProxyResolver
  private readonly tlsSessions = new Map<string, Buffer>()
  /** Fallback-route proxies that just failed, by proxy authority: dialled around for a while. */
  private readonly failedProxies = new Map<string, number>()
  private readonly now: () => number
  /** Resolves target and proxy hostnames; Node's dns.lookup when unset. */
  private readonly lookup: LookupFunction | undefined
  /** The certificates wss dials trust; Node's default list when unset or undefined. */
  private readonly resolveTrust: (() => Promise<SecureContext | undefined>) | undefined

  constructor(options: {
    secure: boolean
    resolveProxy: WebSocketProxyResolver
    lookup?: LookupFunction
    resolveTrust?: () => Promise<SecureContext | undefined>
    now?: () => number
  }) {
    super({ keepAlive: false, maxSockets: Infinity })
    // Node's ClientRequest requires agent.protocol to match https.request or http.request.
    this.protocol = options.secure ? 'https:' : 'http:'
    this.resolveProxy = options.resolveProxy
    this.now = options.now ?? Date.now
    this.lookup = options.lookup
    this.resolveTrust = options.resolveTrust
  }

  override createConnection(
    requestOptions: ConnectRequestOptions,
    callback?: ConnectCallback
  ): Duplex | null | undefined {
    if (!callback) {
      return undefined
    }
    const secure = this.protocol === 'https:'
    const host = unbracketHost(requestOptions.host || 'localhost')
    const port = Number(requestOptions.port || (secure ? 443 : 80))
    let target: URL
    try {
      target = new URL(`${secure ? 'wss' : 'ws'}://${formatHostForAuthority(host)}:${port}`)
    } catch (error) {
      invokeConnectError(callback, toError(error))
      return undefined
    }
    let options = requestOptions
    const openDirect = (): Duplex =>
      secure
        ? this.connectTls(options, host, port)
        : netConnect({ host, port, lookup: this.lookup, ...WEBSOCKET_DIAL_OPTIONS })
    const direct = (): void => {
      let socket: Duplex
      try {
        socket = openDirect()
      } catch (error) {
        invokeConnectError(callback, toError(error))
        return
      }
      callback(null, socket)
    }
    const trust = secure ? this.resolveTrust?.() : undefined
    void Promise.all([this.resolveProxy(target), trust]).then(
      ([route, secureContext]) => {
        options = withTrust(requestOptions, secureContext)
        if (!route) {
          direct()
          return
        }
        const tunnel = new HttpConnectProxyAgent(route.proxy, target, this.lookup)
        if (!route.directFallback) {
          tunnel.createConnection(options, callback)
          return
        }
        this.raceTunnelAndDirect(tunnel, route.proxy, options, secure, callback, openDirect)
      },
      (error: unknown) => invokeConnectError(callback, toError(error))
    )
    return undefined
  }

  private recentlyFailed(proxy: URL): boolean {
    const failedAt = this.failedProxies.get(proxy.host)
    if (failedAt === undefined) {
      return false
    }
    if (this.now() - failedAt < FAILED_PROXY_SKIP_MS) {
      return true
    }
    this.failedProxies.delete(proxy.host)
    return false
  }

  /** Proxy settings or the network changed: every proxy gets tried again. */
  forgetFailedProxies(): void {
    this.failedProxies.clear()
  }

  /**
   * A fallback (OS-sourced) route: the tunnel gets FALLBACK_TUNNEL_BUDGET_MS on its own, then a
   * direct dial races it while the tunnel keeps going up to FALLBACK_TUNNEL_MAX_MS; whichever is
   * ready first (TLS handshake done, for wss) is handed over and the other destroyed. Only a direct
   * win marks the proxy to be dialled around for FAILED_PROXY_SKIP_MS, so a slow proxy on a
   * proxy-only network still connects and is never skipped. A skipped proxy dials direct first,
   * and a direct dial that fails clears the skip and tries the tunnel.
   */
  private raceTunnelAndDirect(
    tunnel: HttpConnectProxyAgent,
    proxy: URL,
    options: ConnectRequestOptions,
    secure: boolean,
    callback: ConnectCallback,
    openDirect: () => Duplex
  ): void {
    const readyEvent = secure ? 'secureConnect' : 'connect'
    let done = false
    let tunnelState: 'idle' | 'trying' | 'failed' = 'idle'
    let directState: 'idle' | 'trying' | 'failed' = 'idle'
    let lastError: Error = new Error('WebSocket route failed')
    let tunnelSocket: Duplex | null = null
    let directSocket: Duplex | null = null
    const timers: ReturnType<typeof setTimeout>[] = []
    const later = (ms: number, run: () => void): void => {
      const timer = setTimeout(run, ms)
      timer.unref?.()
      timers.push(timer)
    }
    const finish = (winner: 'tunnel' | 'direct', stream: Duplex): void => {
      done = true
      for (const timer of timers) {
        clearTimeout(timer)
      }
      if (winner === 'direct') {
        this.failedProxies.set(proxy.host, this.now())
        tunnelSocket?.destroy()
        tunnel.destroy()
      } else {
        // The proxy works after all: a skip that sent this dial direct first is cleared.
        this.failedProxies.delete(proxy.host)
        directSocket?.destroy()
      }
      callback(null, stream)
    }
    const failIfBothFailed = (): void => {
      if (!done && tunnelState === 'failed' && directState === 'failed') {
        done = true
        for (const timer of timers) {
          clearTimeout(timer)
        }
        invokeConnectError(callback, lastError)
      }
    }
    // Hands `socket` over once it is ready; its error listener goes with the handover.
    const whenReady = (
      socket: Duplex,
      onReady: () => void,
      onFail: (error: Error) => void
    ): void => {
      const ready = (): void => {
        socket.off('error', failed)
        if (done) {
          socket.destroy()
          return
        }
        onReady()
      }
      const failed = (error: Error): void => {
        socket.off(readyEvent, ready)
        socket.destroy()
        onFail(error)
      }
      socket.once(readyEvent, ready)
      socket.once('error', failed)
    }
    const tunnelFailed = (error: Error): void => {
      if (tunnelState === 'failed') {
        return
      }
      tunnelState = 'failed'
      lastError = error
      tunnelSocket?.destroy()
      tunnel.destroy()
      if (directState === 'idle') {
        startDirect()
      }
      failIfBothFailed()
    }
    const directFailed = (error: Error): void => {
      directState = 'failed'
      lastError = error
      this.failedProxies.delete(proxy.host)
      if (tunnelState === 'idle') {
        startTunnel()
      }
      failIfBothFailed()
    }
    const startDirect = (): void => {
      if (done || directState !== 'idle') {
        return
      }
      directState = 'trying'
      let socket: Duplex
      try {
        socket = openDirect()
      } catch (error) {
        directFailed(toError(error))
        return
      }
      directSocket = socket
      // A direct dial that hangs counts as failed after the same deadline as the tunnel.
      later(FALLBACK_TUNNEL_MAX_MS, () => {
        if (!done && directState === 'trying') {
          socket.destroy()
          directFailed(new Error(`Direct dial not ready after ${FALLBACK_TUNNEL_MAX_MS}ms`))
        }
      })
      whenReady(socket, () => finish('direct', socket), directFailed)
    }
    const startTunnel = (): void => {
      if (done || tunnelState !== 'idle') {
        return
      }
      tunnelState = 'trying'
      later(FALLBACK_TUNNEL_MAX_MS, () =>
        tunnelFailed(new Error(`Proxy tunnel not ready after ${FALLBACK_TUNNEL_MAX_MS}ms`))
      )
      tunnel.createConnection({ ...options, timeout: FALLBACK_TUNNEL_MAX_MS }, (error, stream) => {
        if (done || tunnelState === 'failed') {
          stream.destroy()
          return
        }
        if (error) {
          tunnelFailed(error)
          return
        }
        tunnelSocket = stream
        if (!secure) {
          finish('tunnel', stream)
          return
        }
        // Only a completed handshake proves the tunnel: an intercepting proxy fails it here.
        whenReady(stream, () => finish('tunnel', stream), tunnelFailed)
      })
      later(FALLBACK_TUNNEL_BUDGET_MS, startDirect)
    }
    if (this.recentlyFailed(proxy)) {
      // Direct first; the tunnel joins after the same budget if direct is not ready by then.
      startDirect()
      later(FALLBACK_TUNNEL_BUDGET_MS, startTunnel)
    } else {
      startTunnel()
    }
  }

  private connectTls(options: ConnectRequestOptions, host: string, port: number): Duplex {
    const servername =
      typeof options.servername === 'string' && options.servername.length > 0
        ? options.servername
        : host
    const sessionKey = tlsSessionKey(options, host, port, servername)
    const session = sessionKey === null ? undefined : this.tlsSessions.get(sessionKey)
    const socket = tlsConnect({
      host,
      port,
      lookup: this.lookup,
      ...WEBSOCKET_DIAL_OPTIONS,
      servername: isIP(servername) ? '' : servername,
      ...targetTlsOptions(options),
      ...(session ? { session } : {})
    })
    if (sessionKey === null) {
      return socket
    }
    socket.on('session', (next: Buffer) => {
      this.tlsSessions.delete(sessionKey)
      this.tlsSessions.set(sessionKey, next)
      if (this.tlsSessions.size > MAX_CACHED_TLS_SESSIONS) {
        const oldest = this.tlsSessions.keys().next().value
        if (oldest !== undefined) {
          this.tlsSessions.delete(oldest)
        }
      }
    })
    // Like https.Agent: a failed dial must not resume that session again.
    socket.once('error', () => this.tlsSessions.delete(sessionKey))
    return socket
  }
}
