import { Agent } from 'node:http'
import { connect as netConnect, isIP } from 'node:net'
import type { Duplex } from 'node:stream'
import { connect as tlsConnect } from 'node:tls'
import {
  formatHostForAuthority,
  HttpConnectProxyAgent,
  invokeConnectError,
  targetTlsOptions,
  unbracketHost,
  type ConnectRequestOptions
} from './env-proxy-websocket-agent'

const MAX_CACHED_TLS_SESSIONS = 16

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

type ConnectCallback = (err: Error | null, stream: Duplex) => void

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

/**
 * A long-lived WebSocket agent that picks each connection's route as it opens, so sockets follow
 * proxy changes without being rebuilt. Direct TLS dials resume the previous session to the same
 * target, like https.Agent.
 */
export class RoutedWebSocketAgent extends Agent {
  readonly protocol: 'http:' | 'https:'
  private readonly resolveProxy: WebSocketProxyResolver
  private readonly tlsSessions = new Map<string, Buffer>()

  constructor(options: { secure: boolean; resolveProxy: WebSocketProxyResolver }) {
    super({ keepAlive: false, maxSockets: Infinity })
    // Node's ClientRequest requires agent.protocol to match https.request or http.request.
    this.protocol = options.secure ? 'https:' : 'http:'
    this.resolveProxy = options.resolveProxy
  }

  override createConnection(
    options: ConnectRequestOptions,
    callback?: ConnectCallback
  ): Duplex | null | undefined {
    if (!callback) {
      return undefined
    }
    const secure = this.protocol === 'https:'
    const host = unbracketHost(options.host || 'localhost')
    const port = Number(options.port || (secure ? 443 : 80))
    let target: URL
    try {
      target = new URL(`${secure ? 'wss' : 'ws'}://${formatHostForAuthority(host)}:${port}`)
    } catch (error) {
      invokeConnectError(callback, asError(error))
      return undefined
    }
    const direct = (): void => {
      let socket: Duplex
      try {
        socket = secure ? this.connectTls(options, host, port) : netConnect({ host, port })
      } catch (error) {
        invokeConnectError(callback, asError(error))
        return
      }
      callback(null, socket)
    }
    void this.resolveProxy(target).then(
      (route) => {
        if (!route) {
          direct()
          return
        }
        const tunnel = new HttpConnectProxyAgent(route.proxy, target)
        if (!route.directFallback) {
          tunnel.createConnection(options, callback)
          return
        }
        tunnel.createConnection(options, (error, stream) => {
          if (error) {
            direct()
            return
          }
          if (!secure) {
            callback(null, stream)
            return
          }
          // Only a completed handshake proves the tunnel: an intercepting proxy fails it here.
          const settle = (ok: boolean): void => {
            stream.off('secureConnect', onSecure)
            stream.off('error', onError)
            if (ok) {
              callback(null, stream)
            } else {
              stream.destroy()
              direct()
            }
          }
          const onSecure = (): void => settle(true)
          const onError = (): void => settle(false)
          stream.once('secureConnect', onSecure)
          stream.once('error', onError)
        })
      },
      (error: unknown) => invokeConnectError(callback, asError(error))
    )
    return undefined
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
