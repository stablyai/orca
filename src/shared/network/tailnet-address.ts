export function isCgnatIPv4Address(address: string): boolean {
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

  // Shared carrier-grade NAT space (Tailscale, Twingate, and other overlays); ownership is unverified.
  return octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127
}
