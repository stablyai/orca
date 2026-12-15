// SSH forwarding needs only loopback; network exposure must be an explicit operator choice.
import { BlockList, isIP } from 'node:net'

export const TOPOD_LOOPBACK_BIND_HOST = '127.0.0.1'

const LOOPBACK_ADDRESSES = new BlockList()
LOOPBACK_ADDRESSES.addSubnet('127.0.0.0', 8, 'ipv4')
LOOPBACK_ADDRESSES.addAddress('::1', 'ipv6')

export class TopodBindAddressError extends Error {
  readonly code = 'topod_invalid_bind_address'
}

/** Require literal IPs so DNS cannot silently choose a public/private bind interface. */
export function resolveTopodBindHost(raw?: string): string {
  if (raw === undefined) {
    return TOPOD_LOOPBACK_BIND_HOST
  }
  const value = raw.trim()
  if (value === '') {
    throw new TopodBindAddressError('--bind expects an address')
  }
  if (value === 'localhost') {
    return TOPOD_LOOPBACK_BIND_HOST
  }
  if (value.includes('%')) {
    throw new TopodBindAddressError(
      `--bind does not support scoped IPv6 addresses (got '${value}'). Use an unscoped literal IPv6 address.`
    )
  }
  if (isIP(value) === 0) {
    throw new TopodBindAddressError(
      `--bind expects a literal IP address (got '${value}'). Hostnames are refused because ` +
        'DNS decides which interface would be bound. Use 127.0.0.1 for loopback, or ' +
        '0.0.0.0 to expose every interface.'
    )
  }
  return value
}

/** BlockList canonicalizes literals, so expanded IPv6 and IPv4-mapped spellings of loopback match too. */
export function isLoopbackBindHost(host: string): boolean {
  // topod validates the raw flag before resolveTopodBindHost maps 'localhost' to 127.0.0.1.
  const value = host.trim()
  if (value.toLowerCase() === 'localhost') {
    return true
  }
  const family = isIP(value)
  return family !== 0 && LOOPBACK_ADDRESSES.check(value, family === 6 ? 'ipv6' : 'ipv4')
}

export function bindHostIsNetworkExposed(host: string): boolean {
  return !isLoopbackBindHost(host)
}

export function describeTopodBindExposure(host: string): string {
  return bindHostIsNetworkExposed(host)
    ? `topod is bound to ${host} and is reachable from the network. Anything that can reach ` +
        'this port can attempt pairing.'
    : `topod is bound to ${host} (local only). Reach it from another machine with an SSH ` +
        'local port-forward, or re-launch with --bind to expose it.'
}
