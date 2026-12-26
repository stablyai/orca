import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { normalizePairingBase64 } from './mobile-pairing-base64'
import { PAIRING_ENDPOINT_MAX_CHARACTERS } from './mobile-pairing-protocol-limits'

/**
 * A pairing link minted before its server exists (a coordinator installed with helm). It carries the
 * one-time token instead of the server's key: the client asks the server for its key, which the
 * server proves with that token (bootstrap-pairing-proof), then pairs as with any other link.
 */
export const BOOTSTRAP_PAIRING_VERSION = 1
/** The one HTTP path a server answers a bootstrap with, on its serve port. */
export const BOOTSTRAP_PAIRING_PATH = '/pairing/bootstrap'
export const BOOTSTRAP_PAIRING_MAX_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const BOOTSTRAP_PAIRING_DEFAULT_TTL_MS = 24 * 60 * 60 * 1000

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/
const DEVICE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

function isWebSocketUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (url.protocol === 'ws:' || url.protocol === 'wss:') && url.hostname !== ''
  } catch {
    return false
  }
}

export const BootstrapPairingSchema = lazyZodSchema(() =>
  z.object({
    v: z.literal(BOOTSTRAP_PAIRING_VERSION),
    endpoint: z.string().min(1).max(PAIRING_ENDPOINT_MAX_CHARACTERS).refine(isWebSocketUrl),
    deviceId: z.string().regex(DEVICE_ID_PATTERN),
    token: z.string().regex(TOKEN_PATTERN),
    expiresAt: z.number().int().positive(),
    name: z.string().min(1).max(63).optional()
  })
)
export type BootstrapPairing = z.infer<typeof BootstrapPairingSchema>

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(code: string): string {
  const binary = atob(normalizePairingBase64(code))
  return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)))
}

export function encodeBootstrapPairingLink(pairing: BootstrapPairing): string {
  const code = toBase64Url(JSON.stringify(BootstrapPairingSchema.parse(pairing)))
  return `orca://pair?bootstrap=${code}`
}

/** The link, or its bare code; null for anything else (an ordinary pairing link included). */
export function parseBootstrapPairingLink(input: string): BootstrapPairing | null {
  const trimmed = input.trim()
  if (trimmed.length === 0 || trimmed.length > 4096) {
    return null
  }
  let code = trimmed
  if (trimmed.toLowerCase().startsWith('orca://')) {
    let url: URL
    try {
      url = new URL(trimmed)
    } catch {
      return null
    }
    if (url.protocol !== 'orca:' || url.hostname !== 'pair') {
      return null
    }
    const found = url.searchParams.get('bootstrap')
    if (!found) {
      return null
    }
    code = found
  }
  try {
    const parsed = BootstrapPairingSchema.safeParse(JSON.parse(fromBase64Url(code)))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** The HTTP(S) URL of the server's bootstrap answer, next to its WebSocket endpoint. */
export function bootstrapPairingUrl(
  pairing: Pick<BootstrapPairing, 'endpoint' | 'deviceId'>
): string {
  const url = new URL(pairing.endpoint)
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:'
  url.pathname = BOOTSTRAP_PAIRING_PATH
  url.search = `?d=${encodeURIComponent(pairing.deviceId)}`
  url.hash = ''
  return url.toString()
}
