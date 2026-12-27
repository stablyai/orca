import { dottedIPv4FromMappedTail } from './ipv4-mapped-address'

// Why: link-local addresses (IPv4 169.254.0.0/16 from APIPA or idle virtual adapters, IPv6
// fe80::/10) only reach the same link and need a scope id a URL cannot carry, so a phone can
// never dial one as a direct endpoint. Shared by the desktop advertiser and the phone dialer.
export function isLinkLocalAddress(address: string): boolean {
  const host = address
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/%.*$/, '')
  const mapped = host.match(/^::ffff:(.+)$/)
  if (mapped) {
    return isLinkLocalAddress(dottedIPv4FromMappedTail(mapped[1]!))
  }
  if (host.includes(':')) {
    const firstHextet = Number.parseInt(host.split(':')[0] ?? '', 16)
    return Number.isInteger(firstHextet) && (firstHextet & 0xffc0) === 0xfe80
  }
  const octets = host.split('.')
  return (
    octets.length === 4 &&
    octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255) &&
    octets[0] === '169' &&
    octets[1] === '254'
  )
}

/** False for hostnames and unparseable endpoints: only a link-local IP literal is undialable. */
export function isLinkLocalEndpoint(endpoint: string): boolean {
  try {
    return isLinkLocalAddress(new URL(endpoint).hostname)
  } catch {
    return false
  }
}
