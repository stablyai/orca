export function isTailnetIPv4Address(address: string): boolean {
  const parts = address.split('.')
  if (parts.length !== 4) {
    return false
  }

  const octets = parts.map((part) => {
    if (!/^\d+$/.test(part)) {
      return Number.NaN
    }
    return Number(part)
  })

  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return false
  }

  // 100.64.0.0/10: Tailscale's range, shared with Twingate, WARP and carrier NAT.
  return octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127
}
