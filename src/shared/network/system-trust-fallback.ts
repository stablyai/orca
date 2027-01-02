import { once } from 'node:events'
import { Agent as HttpsAgent } from 'node:https'
import type { Duplex } from 'node:stream'
import {
  connect as tlsConnect,
  type ConnectionOptions,
  type SecureContext,
  type TLSSocket
} from 'node:tls'
import { toError } from '#shared/errors/to-error'

// Failures a longer certificate list can cure; the second connection checks everything again.
const RETRY_CODES = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'CERT_HAS_EXPIRED'
])
const OWN_TRUST_KEYS = ['ca', 'cert', 'key', 'pfx', 'checkServerIdentity'] as const
const DIAL_TIMEOUT_MS = 15_000

type DialOptions = Pick<
  ConnectionOptions,
  'rejectUnauthorized' | 'timeout' | (typeof OWN_TRUST_KEYS)[number]
> & {
  /** Ends the dial: a request cannot destroy a socket it does not have yet. */
  connectSignal?: AbortSignal
}
type Dialed<S> = (error: Error | null, socket: S) => void
type Dial<S> = (trust: SecureContext | undefined, done: Dialed<S>, fail: Dialed<S>) => void

let systemTrust: (() => SecureContext | undefined) | null = null

/** `read` returns Node's list plus the system's, or undefined when a CA setting forbids it. */
export function setSystemTrustFallback(read: () => SecureContext | undefined): void {
  systemTrust = read
}

/** False when none is set up, or the dial brings its own certificates or checks. */
export function mayUseSystemTrust(options: DialOptions): boolean {
  const own = OWN_TRUST_KEYS.some((key) => options[key] !== undefined)
  return systemTrust !== null && !own && options.rejectUnauthorized !== false
}

/** Connects with Node's own list, and once more with the system's too if only that list refused. */
export function dialWithSystemTrust<S>(dial: Dial<S>, done: Dialed<S>): void {
  const retry: Dialed<S> = (error, socket) => {
    const curable = error && 'code' in error && RETRY_CODES.has(String(error.code))
    const trust = curable ? systemTrust?.() : undefined
    if (trust) {
      dial(trust, done, done)
    } else {
      done(error, socket)
    }
  }
  dial(undefined, retry, done)
}

/** One limit for both tries: the caller's signal, its agent closing, or its timeout. */
export function dialSignal(options: DialOptions, closed: AbortSignal): AbortSignal {
  const limits = [closed, AbortSignal.timeout(options.timeout || DIAL_TIMEOUT_MS)]
  return AbortSignal.any(options.connectSignal ? [options.connectSignal, ...limits] : limits)
}

/** Hands the socket over after its handshake: until then the dial may be repeated or cancelled. */
export function whenSecure(socket: TLSSocket, done: Dialed<TLSSocket>, signal: AbortSignal): void {
  once(socket, 'secureConnect', { signal }).then(
    () => done(null, socket),
    (error: unknown) => {
      socket.destroy()
      // The reason of a cancelled dial has no TLS code, so it is never tried again.
      done(toError(signal.reason ?? error), socket)
    }
  )
}

/** One direct TLS connection for an agent; `closed` aborts when that agent is destroyed. */
export function connectWithSystemTrust(
  options: DialOptions,
  closed: AbortSignal,
  connect: (secureContext: SecureContext | undefined) => TLSSocket,
  done: Dialed<TLSSocket>
): void {
  const signal = dialSignal(options, closed)
  dialWithSystemTrust((trust, settle) => whenSecure(connect(trust), settle, signal), done)
}

export class SystemTrustHttpsAgent extends HttpsAgent {
  private readonly closed = new AbortController()

  override destroy(): void {
    this.closed.abort()
    super.destroy()
  }

  override createConnection(
    options: ConnectionOptions & DialOptions,
    done: (error: Error | null, socket: Duplex) => void
  ): Duplex | null | undefined {
    if (!mayUseSystemTrust(options)) {
      return super.createConnection(options, done)
    }
    const connect = (secureContext?: SecureContext): TLSSocket =>
      tlsConnect({ ...options, secureContext })
    connectWithSystemTrust(options, this.closed.signal, connect, done)
    return undefined
  }
}
