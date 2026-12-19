import { parseBootstrapPairingLink } from './bootstrap-pairing-link'
import { parsePairingCodeDetailed, type PairingCodeParseFailureReason } from './pairing'
import type { PairingOffer } from './mobile-relay-pairing-offer'
import { isPrivateIpv6Address } from '../../network/private-ipv6-address'
import { isTailnetIPv4Address } from '../../network/tailnet-address'

// `vpn` is 100.64/10: Tailscale's IPv4 range, but Twingate, WARP and carriers use it too.
export type RemotePairingEndpointKind =
  | 'loopback'
  | 'tailscale'
  | 'vpn'
  | 'lan'
  | 'public'
  | 'custom'

export type ParsedHostAccessLink = {
  pairing: PairingOffer
  displayEndpoint: string
  endpointKind: RemotePairingEndpointKind
}

export type HostAccessLinkErrorKind =
  | 'invalid-input'
  | 'extra-text-or-quotes'
  | 'whitespace-in-code'
  | 'incomplete-code'
  | 'expired-link'
  | 'unsupported-version'
  | 'incompatible-payload'
  | 'mobile-only'
  | 'invalid-destination'
  | 'unsupported-destination'
  | 'non-connectable-destination'

export type ParseHostAccessLinkResult =
  | { ok: true; value: ParsedHostAccessLink }
  | { ok: false; kind: HostAccessLinkErrorKind; message: string }

const LOOPBACK_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'localhost6',
  'localhost6.localdomain6',
  'ip6-localhost',
  'ip6-loopback',
  '127.0.0.1',
  '::1'
])

// Why: 127.example.com also starts with "127."; a numeric last label is what makes a host an IPv4 address.
const NUMERIC_LAST_LABEL_RE = /(?:^|\.)(?:\d+|0x[\da-f]*)$/

function isPrivateIPv4Address(hostname: string): boolean {
  const octets = hostname.split('.').map(Number)
  // Why: Number also reads 1e0, 0b1 and an empty label as integers, so the DNS name 10.0.0.1e0 looked like 10/8.
  if (!/^(?:\d+|0x[\da-f]+)(?:\.(?:\d+|0x[\da-f]+)){3}$/.test(hostname)) {
    return false
  }
  return (
    octets[0] === 10 ||
    (octets[0] === 172 && octets[1]! >= 16 && octets[1]! <= 31) ||
    (octets[0] === 192 && octets[1] === 168) ||
    (octets[0] === 169 && octets[1] === 254)
  )
}

function getEmbeddedIPv4Address(hostname: string): string | null {
  const match = hostname.match(/^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i)
  if (!match) {
    return null
  }
  const high = Number.parseInt(match[1]!, 16)
  const low = Number.parseInt(match[2]!, 16)
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`
}

export function classifyRemotePairingHostname(hostname: string): RemotePairingEndpointKind {
  const normalized = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
  const embeddedIPv4 = getEmbeddedIPv4Address(normalized)
  if (embeddedIPv4) {
    return classifyRemotePairingHostname(embeddedIPv4)
  }
  if (
    LOOPBACK_HOSTS.has(normalized) ||
    normalized.endsWith('.localhost') ||
    (normalized.startsWith('127.') && NUMERIC_LAST_LABEL_RE.test(normalized))
  ) {
    return 'loopback'
  }
  // Why: Tailscale's fd7a:115c:a1e0::/48 is inside fc00::/7, so it has to be matched before the private ranges.
  if (normalized.startsWith('fd7a:115c:a1e0:')) {
    return 'tailscale'
  }
  if (isTailnetIPv4Address(normalized)) {
    return 'vpn'
  }
  if (isPrivateIPv4Address(normalized) || isPrivateIpv6Address(normalized)) {
    return 'lan'
  }
  return normalized.includes('.') || normalized.includes(':') ? 'public' : 'custom'
}

function mapPairingCodeFailure(reason: PairingCodeParseFailureReason): ParseHostAccessLinkResult {
  switch (reason) {
    case 'extra-text-or-quotes':
      return {
        ok: false,
        kind: 'extra-text-or-quotes',
        message: 'Remove surrounding quotes or extra text around the orca://pair?... link.'
      }
    case 'whitespace-in-code':
      return {
        ok: false,
        kind: 'whitespace-in-code',
        message:
          'This pairing code contains spaces or line breaks. Copy it as a single unbroken line.'
      }
    case 'incomplete-code':
      return {
        ok: false,
        kind: 'incomplete-code',
        message: 'This pairing code looks incomplete or cut off. Copy the full link and try again.'
      }
    case 'mobile-only':
      return {
        ok: false,
        kind: 'mobile-only',
        message: 'This link grants mobile-only access. Generate a link for another Orca client.'
      }
    case 'expired-link':
      return {
        ok: false,
        kind: 'expired-link',
        message: 'This access link has expired. Generate a new link on the other host.'
      }
    case 'unsupported-version':
      return {
        ok: false,
        kind: 'unsupported-version',
        message:
          'This access link uses an unsupported version. Update Orca on both devices and generate a new link.'
      }
    case 'incompatible-payload':
      return {
        ok: false,
        kind: 'incompatible-payload',
        message:
          'This access link is invalid or incompatible with this version of Orca. Generate a new link on the other host.'
      }
    case 'empty':
    case 'invalid-input':
      return {
        ok: false,
        kind: 'invalid-input',
        message: 'Enter an Orca access link or bare pairing code.'
      }
  }
}

export function parseHostAccessLink(input: string): ParseHostAccessLinkResult {
  const parsed = parsePairingCodeDetailed(input)
  if (!parsed.ok) {
    return mapPairingCodeFailure(parsed.reason)
  }
  const pairing = parsed.offer
  if (pairing.scope === 'mobile') {
    return {
      ok: false,
      kind: 'mobile-only',
      message: 'This link grants mobile-only access. Generate a link for another Orca client.'
    }
  }
  let endpoint: URL
  try {
    endpoint = new URL(pairing.endpoint)
  } catch {
    return {
      ok: false,
      kind: 'invalid-destination',
      message: 'This access link contains an invalid destination.'
    }
  }
  if (
    (endpoint.protocol !== 'ws:' && endpoint.protocol !== 'wss:') ||
    !endpoint.hostname ||
    endpoint.hash !== ''
  ) {
    return {
      ok: false,
      kind: 'unsupported-destination',
      message: 'This access link contains an unsupported destination.'
    }
  }
  const normalizedHostname = endpoint.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (
    normalizedHostname === '0.0.0.0' ||
    normalizedHostname === '::' ||
    getEmbeddedIPv4Address(normalizedHostname) === '0.0.0.0' ||
    endpoint.port === '0'
  ) {
    return {
      ok: false,
      kind: 'non-connectable-destination',
      message: 'This access link contains a non-connectable destination.'
    }
  }
  return {
    ok: true,
    value: {
      pairing,
      displayEndpoint: endpoint.host,
      endpointKind: classifyRemotePairingHostname(endpoint.hostname)
    }
  }
}

export type HostAccessDestination = Omit<ParsedHostAccessLink, 'pairing'>

/** Where a pasted link leads, for display: an ordinary link, or a coordinator's install link whose
 *  key is learned (and proven) only when it is added. */
export function parseHostAccessDestination(
  input: string
): { ok: true; value: HostAccessDestination } | Extract<ParseHostAccessLinkResult, { ok: false }> {
  const bootstrap = parseBootstrapPairingLink(input)
  if (!bootstrap) {
    return parseHostAccessLink(input)
  }
  const endpoint = new URL(bootstrap.endpoint)
  return {
    ok: true,
    value: {
      displayEndpoint: endpoint.host,
      endpointKind: classifyRemotePairingHostname(endpoint.hostname)
    }
  }
}
