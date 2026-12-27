import { isPrivateIpv6Address } from './private-ipv6-address'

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

function toDottedIPv4(high: number, low: number): string {
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`
}

// WHATWG URLs serialize a.b.c.d in ::ffff:a.b.c.d as ::ffff:xxxx:yyyy, and the deprecated
// IPv4-compatible ::a.b.c.d as ::xxxx:yyyy (or ::yyyy when the top 16 bits are zero).
function decodeIpv4MappedIpv6(bare: string): string | null {
  const mapped = bare.match(/^::ffff:(.+)$/)
  if (mapped) {
    const tail = mapped[1]!
    const hex = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
    if (hex) {
      return toDottedIPv4(Number.parseInt(hex[1]!, 16), Number.parseInt(hex[2]!, 16))
    }
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(tail)) {
      return tail
    }
    // `::ffff:1` has only one trailing group, so it is IPv4-compatible rather than mapped.
  }
  const compatible = bare.match(/^::([0-9a-f]{1,4})(?::([0-9a-f]{1,4}))?$/)
  if (!compatible) {
    return null
  }
  const high = compatible[2] === undefined ? 0 : Number.parseInt(compatible[1]!, 16)
  const low = Number.parseInt(compatible[2] ?? compatible[1]!, 16)
  return toDottedIPv4(high, low)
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
