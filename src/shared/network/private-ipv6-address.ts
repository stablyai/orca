const IPV6_FIRST_HEXTET_RE = /^[0-9a-f]{1,4}$/i
const IPV6_CHARACTERS_RE = /^[0-9a-f:.]+$/i

/** fc00::/7 (ULA) and fe80::/10 (link-local), matched on genuine IPv6 literals only. */
export function isPrivateIpv6Address(hostname: string): boolean {
  const unbracketed =
    hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname
  const bare = unbracketed.split('%', 1)[0] ?? ''
  // Require at least two colons and pure IPv6 characters so `fd00.example.com:80` never matches.
  if (bare.indexOf(':') === bare.lastIndexOf(':') || !IPV6_CHARACTERS_RE.test(bare)) {
    return false
  }
  const firstSegment = bare.split(':', 1)[0] ?? ''
  if (!IPV6_FIRST_HEXTET_RE.test(firstSegment)) {
    return false
  }
  const firstHextet = Number.parseInt(firstSegment, 16)
  return (firstHextet & 0xfe00) === 0xfc00 || (firstHextet & 0xffc0) === 0xfe80
}
