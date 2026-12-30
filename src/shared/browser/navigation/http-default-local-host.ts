import { isPrivateIpv6Address } from '../../network/private-ipv6-address'

export const IPV4_PATTERN =
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/

// Prefer HTTP for private development addresses; public IPs need HTTPS because HSTS cannot protect them.
export function isPrivateIpv4(host: string): boolean {
  if (!IPV4_PATTERN.test(host)) {
    return false
  }
  const dot1 = host.indexOf('.')
  const dot2 = host.indexOf('.', dot1 + 1)
  const first = Number(host.slice(0, dot1))
  const second = Number(host.slice(dot1 + 1, dot2))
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

// WHATWG URLs serialize ::ffff:a.b.c.d as ::ffff:xxxx:yyyy.
function decodeIpv4MappedIpv6(bare: string): string | null {
  const mapped = bare.match(/^::ffff:(.+)$/)
  if (!mapped) {
    return null
  }
  const tail = mapped[1]!
  const hex = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
  if (!hex) {
    return tail
  }
  const high = Number.parseInt(hex[1]!, 16)
  const low = Number.parseInt(hex[2]!, 16)
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`
}

export function isHttpDefaultLocalIpv6(host: string): boolean {
  const bare = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
  if (bare === '::' || bare === '::1') {
    return true
  }
  const mappedIpv4 = decodeIpv4MappedIpv6(bare)
  if (mappedIpv4 !== null) {
    return isPrivateIpv4(mappedIpv4)
  }
  return isPrivateIpv6Address(bare)
}

export function isHttpDefaultLocalHostname(hostname: string): boolean {
  return hostname.endsWith('.localhost') || hostname.endsWith('.local') || isPrivateIpv4(hostname)
}
