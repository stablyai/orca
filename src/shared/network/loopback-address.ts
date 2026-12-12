/** Canonical dotted-quad IPv4 loopback (127.0.0.0/8), rejecting leading zeros. */
export function isCanonicalIpv4Loopback(host: string): boolean {
  const octets = host.split('.')
  if (octets.length !== 4 || octets.some((octet) => !/^\d{1,3}$/.test(octet))) {
    return false
  }
  const values = octets.map(Number)
  return (
    values[0] === 127 &&
    values.every((value, index) => value >= 0 && value <= 255 && octets[index] === String(value))
  )
}

// Why: a loopback address (127.0.0.0/8, ::1, localhost) names the dialer itself. A pairing offer
// carries one only when the host had nothing else to advertise, so a phone can never reach the
// host through it. Shared by the desktop advertiser and the phone dialer.
export function isLoopbackAddress(address: string): boolean {
  const host = address
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/%.*$/, '')
    .replace(/\.$/, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') {
    return true
  }
  const mapped = host.match(/^::ffff:(.+)$/)
  if (mapped) {
    return isLoopbackAddress(mappedIPv4(mapped[1]!))
  }
  const octets = host.split('.')
  return (
    octets.length === 4 &&
    octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255) &&
    octets[0] === '127'
  )
}

/** False for other hostnames and unparseable endpoints. */
export function isLoopbackEndpoint(endpoint: string): boolean {
  try {
    return isLoopbackAddress(new URL(endpoint).hostname)
  } catch {
    return false
  }
}

// WHATWG URLs serialize ::ffff:127.0.0.1 as ::ffff:7f00:1.
function mappedIPv4(tail: string): string {
  const hex = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
  if (!hex) {
    return tail
  }
  const high = Number.parseInt(hex[1]!, 16)
  const low = Number.parseInt(hex[2]!, 16)
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`
}
