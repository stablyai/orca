import { lookup } from 'node:dns'
import { connect, isIP, type LookupFunction, type Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { connect as tlsConnect } from 'node:tls'
import { SocksClient } from 'socks'
import { decodeURIComponentOrOriginal } from '../../text/lenient-uri-decoding'
import {
  invokeConnectError,
  isValidPort,
  parseExplicitPort,
  targetTlsOptions,
  unbracketHost,
  type ConnectRequestOptions
} from './http-connect-tunnel'

export function parseSocks5Credentials(proxy: URL): { userId: string; password: string } | null {
  const userId = decodeURIComponentOrOriginal(proxy.username)
  const password = decodeURIComponentOrOriginal(proxy.password)
  // SOCKS5 prefixes each UTF-8 field with a single byte.
  if (Buffer.byteLength(userId) > 255 || Buffer.byteLength(password) > 255) {
    return null
  }
  return { userId, password }
}

export function openSocks5Tunnel(
  proxy: URL,
  target: URL,
  options: ConnectRequestOptions,
  proxyLookup: LookupFunction | undefined,
  callback: (error: Error | null, stream: Duplex) => void
): void {
  const targetHost = unbracketHost(target.hostname)
  const secure = target.protocol === 'wss:'
  const targetPort = parseExplicitPort(target.port, secure ? 443 : 80)
  const proxyPort = parseExplicitPort(proxy.port, 1080)
  const signal = options.proxyConnectSignal
  const timeoutMs =
    typeof options.timeout === 'number' && Number.isFinite(options.timeout) && options.timeout > 0
      ? options.timeout
      : 15_000
  let socket: Socket | undefined
  let settled = false
  const cleanup = (): void => {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
    socket?.off('error', onSocketError)
  }
  const fail = (message: string): void => {
    if (settled) {
      return
    }
    settled = true
    cleanup()
    socket?.destroy()
    invokeConnectError(callback, new Error(message))
  }
  const abort = (): void => fail('SOCKS5 connection aborted')
  const onSocketError = (): void => fail('SOCKS5 proxy connection failed')
  const timer = setTimeout(() => fail('SOCKS5 connection timed out'), timeoutMs)
  timer.unref()
  if (signal?.aborted) {
    abort()
    return
  }
  signal?.addEventListener('abort', abort, { once: true })
  if (!targetHost || !isValidPort(targetPort) || !isValidPort(proxyPort)) {
    fail('Invalid SOCKS5 proxy address')
    return
  }

  const credentials = parseSocks5Credentials(proxy)
  if (!credentials) {
    fail('Invalid SOCKS5 proxy credentials')
    return
  }

  const tunnel = (destination: string): void => {
    if (settled) {
      return
    }
    const proxyHost = unbracketHost(proxy.hostname)
    const rawSocket = connect({ host: proxyHost, port: proxyPort, lookup: proxyLookup })
    socket = rawSocket
    rawSocket.once('error', onSocketError)
    rawSocket.once('connect', () => {
      if (settled) {
        rawSocket.destroy()
        return
      }
      void SocksClient.createConnection({
        command: 'connect',
        proxy: {
          host: proxyHost,
          port: proxyPort,
          type: 5,
          ...credentials
        },
        destination: { host: destination, port: targetPort },
        existing_socket: rawSocket,
        timeout: timeoutMs
      }).then(
        ({ socket: ready }) => {
          if (settled) {
            ready.destroy()
            return
          }
          let stream: Duplex = ready
          if (secure) {
            const name =
              typeof options.servername === 'string' && options.servername.length > 0
                ? options.servername
                : targetHost
            try {
              stream = tlsConnect({
                socket: ready,
                host: targetHost,
                servername: isIP(name) ? '' : name,
                ...targetTlsOptions(options)
              })
            } catch {
              fail('SOCKS5 target TLS connection failed')
              return
            }
          }
          settled = true
          cleanup()
          callback(null, stream)
        },
        () => fail('SOCKS5 proxy handshake failed')
      )
    })
  }
  // As with standard SOCKS5 URL semantics, only socks5h asks the proxy to resolve the destination.
  if (proxy.protocol === 'socks5h:' || isIP(targetHost)) {
    tunnel(targetHost)
  } else {
    const resolve = proxyLookup ?? lookup
    resolve(targetHost, { family: 0 }, (error, address) => {
      if (error || typeof address !== 'string') {
        fail('SOCKS5 target resolution failed')
      } else {
        tunnel(address)
      }
    })
  }
}
