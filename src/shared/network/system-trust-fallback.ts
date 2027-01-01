import { once } from 'node:events'
import { Agent as HttpsAgent } from 'node:https'
import type { Duplex } from 'node:stream'
import {
  connect as tlsConnect,
  createSecureContext,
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
const TLS_TIMEOUT_MS = 15_000

type TrustOptions = Pick<ConnectionOptions, 'rejectUnauthorized' | (typeof OWN_TRUST_KEYS)[number]>
type Dialed<S> = (error: Error | null, socket: S) => void

let readSystemCa: (() => readonly string[] | undefined) | null = null
let parsed: { ca: readonly string[]; context: SecureContext } | null = null
const hostsNeedingSystemCa = new Set<string>()

/** `read` returns Node's list plus the system's, or undefined when a CA setting forbids it. */
export function setSystemTrustFallback(read: () => readonly string[] | undefined): void {
  readSystemCa = read
}

function systemContext(): SecureContext | undefined {
  const ca = readSystemCa?.()
  if (ca && parsed?.ca !== ca) {
    parsed = { ca, context: createSecureContext({ ca: [...ca] }) }
  }
  return ca && parsed?.context
}

/** Connects with Node's own list, and once more with the system's too if only that list refused. */
export function dialWithSystemTrust<S>(
  host: string,
  dial: (secureContext: SecureContext | undefined, done: Dialed<S>) => void,
  done: Dialed<S>
): void {
  const attempt = (context: SecureContext | undefined, mayRetry: boolean): void =>
    dial(context, (error, socket) => {
      const curable = error && 'code' in error && RETRY_CODES.has(String(error.code))
      if (mayRetry && curable && (context || systemContext())) {
        attempt(context ? undefined : systemContext(), false)
        return
      }
      hostsNeedingSystemCa[context && !error ? 'add' : 'delete'](host)
      done(error, socket)
    })
  attempt(hostsNeedingSystemCa.has(host) ? systemContext() : undefined, true)
}

/** The peer's key for a retry; null when the dial brings its own certificates or checks, or none is set up. */
export function systemTrustHost(options: TrustOptions, host: string): string | null {
  const own = OWN_TRUST_KEYS.some((key) => options[key] !== undefined)
  return readSystemCa && !own && options.rejectUnauthorized !== false ? host : null
}

/** Hands the socket over after its handshake: until then the dial may still be repeated. */
export function whenSecure(
  socket: TLSSocket,
  done: Dialed<TLSSocket>,
  cancelled = new AbortController().signal
): void {
  const signal = AbortSignal.any([cancelled, AbortSignal.timeout(TLS_TIMEOUT_MS)])
  once(socket, 'secureConnect', { signal }).then(
    () => done(null, socket),
    (error: unknown) => {
      socket.destroy()
      done(toError(signal.reason ?? error), socket)
    }
  )
}

export class SystemTrustHttpsAgent extends HttpsAgent {
  override createConnection(
    options: ConnectionOptions,
    done: (error: Error | null, socket: Duplex) => void
  ): Duplex | null | undefined {
    const host = systemTrustHost(options, `${options.host}:${options.port}`)
    if (host === null) {
      return super.createConnection(options, done)
    }
    dialWithSystemTrust(
      host,
      (secureContext, settle) => whenSecure(tlsConnect({ ...options, secureContext }), settle),
      done
    )
    return undefined
  }
}
