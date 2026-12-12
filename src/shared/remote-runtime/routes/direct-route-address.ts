import { isLinkLocalAddress } from '../../network/link-local-address'
import { isLoopbackAddress } from '../../network/loopback-address'
import { parseManualNetworkAddress } from '../../network/manual-address'
import { isPrivateIpv6Address } from '../../network/private-ipv6-address'
import { isTailnetIPv4Address } from '../../network/tailnet-address'

export const MAX_ROUTE_URL_LENGTH = 300
export type RouteNetwork = 'lan' | 'vpn' | 'custom'

/** New routes are authorities only. Never copy a pairing URL's userinfo, path or query. */
export function normalizeDirectAddress(input: string, paired?: string): string | null {
  const text = input.trim()
  if (!text || text.length > MAX_ROUTE_URL_LENGTH) {
    return null
  }
  const explicit = /^(wss?):\/\/([^/?#]+)\/?$/i.exec(text)
  const authority = explicit?.[2] ?? text
  if (/[\\/?#@%\s]/.test(authority) || !parseManualNetworkAddress(authority).ok) {
    return null
  }
  try {
    const base = paired ? new URL(paired) : null
    const protocol = explicit ? `${explicit[1]!.toLowerCase()}:` : (base?.protocol ?? 'ws:')
    if (protocol !== 'ws:' && protocol !== 'wss:') {
      return null
    }
    const bareV6 = !authority.startsWith('[') && authority.split(':').length > 2
    if (explicit && bareV6) {
      return null
    }
    const url = new URL(`${protocol}//${bareV6 ? `[${authority}]` : authority}`)
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    if (!host || isUnusable(host)) {
      return null
    }
    // URL drops explicit :80 and :443. Full URLs use WebSocket defaults, bare hosts inherit the paired port.
    const defaultPort = protocol === 'wss:' ? '443' : '80'
    const hasPort = !bareV6 && /:\d+$/.test(authority)
    const port =
      url.port || (explicit || hasPort ? defaultPort : base ? base.port || defaultPort : '6768')
    return `${protocol}//${host.includes(':') ? `[${host}]` : host}:${port}`
  } catch {
    return null
  }
}

function isUnusable(host: string): boolean {
  if (
    isLoopbackAddress(host) ||
    isLinkLocalAddress(host) ||
    /^(?:localhost6?|ip6-(?:localhost|loopback))(?:\.localdomain6?)?$/.test(host)
  ) {
    return true
  }
  if (host.includes(':')) {
    // Also exclude IPv4-mapped/compatible forms so aliases cannot bypass the IPv4 checks.
    return /^ff[0-9a-f]{2}:|^::(?:ffff:)?[0-9a-f]{0,4}(?::[0-9a-f]{1,4})?$/.test(host)
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const first = Number(host.split('.')[0])
    return first === 0 || first >= 224
  }
  return false
}

export function directRouteNetwork(endpoint: string): RouteNetwork {
  const host = new URL(endpoint).hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (
    isTailnetIPv4Address(host) ||
    host.endsWith('.ts.net') ||
    host.startsWith('fd7a:115c:a1e0:')
  ) {
    return 'vpn'
  }
  if (
    isPrivateIpv6Address(host) ||
    host.endsWith('.local') ||
    /^(?:10\.\d+|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+$/.test(host)
  ) {
    return 'lan'
  }
  return 'custom'
}

export function isDirectPairing(endpoint: string): boolean {
  try {
    const url = new URL(endpoint)
    return !!normalizeDirectAddress(`${url.protocol}//${url.host}`)
  } catch {
    return false
  }
}

/** The legacy connection may depend on an opaque proxy path. Keep it out of preferences and views. */
export function visibleRouteAddress(endpoint: string): string {
  const url = new URL(endpoint)
  return normalizeDirectAddress(endpoint) ?? `${url.protocol}//${url.host}/…`
}
