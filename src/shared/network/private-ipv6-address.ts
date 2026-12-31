/** fc00::/7 (ULA) and fe80::/10 (link-local), matched on the 16-bit first hextet. */
export function isPrivateIpv6Address(hostname: string): boolean {
  // Why: parseInt also reads a DNS name's leading hex letters, so fdab.example.com looked like fc00::/7.
  if (!hostname.includes(':')) {
    return false
  }
  const firstHextet = Number.parseInt(hostname.split(':')[0] ?? '', 16)
  return (
    Number.isInteger(firstHextet) &&
    ((firstHextet & 0xfe00) === 0xfc00 || (firstHextet & 0xffc0) === 0xfe80)
  )
}
