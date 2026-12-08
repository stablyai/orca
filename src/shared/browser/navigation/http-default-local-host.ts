import { isLinkLocalAddress } from '../../network/link-local-address'
import { isLoopbackAddress } from '../../network/loopback-address'

export const IPV4_PATTERN =
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/

// Prefer HTTP for private development addresses; public IPs need HTTPS because HSTS cannot protect them.
export function isPrivateIpv4(host: string): boolean {
  if (!IPV4_PATTERN.test(host)) {
    return false
  }
  const [first = 0, second = 0] = host.split('.').map(Number)
  return (
    first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 100 && second >= 64 && second <= 127) || // CGNAT, incl. Tailscale
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 169 && second === 254) ||
    (first === 192 && second === 168)
  )
}

export function isHttpDefaultLocalIpv6(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, '').toLowerCase()
  const firstHextet = Number.parseInt(bare.split(':')[0] ?? '', 16)
  return (
    bare === '::' ||
    isLoopbackAddress(bare) ||
    isLinkLocalAddress(bare) ||
    (Number.isInteger(firstHextet) && (firstHextet & 0xfe00) === 0xfc00) // ULA fc00::/7
  )
}

export function isHttpDefaultLocalHostname(hostname: string): boolean {
  return hostname.endsWith('.localhost') || hostname.endsWith('.local') || isPrivateIpv4(hostname)
}
