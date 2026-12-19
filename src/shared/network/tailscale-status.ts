export type TailscalePeer = {
  hostname: string
  /** MagicDNS name, or the tailnet IP when MagicDNS is off. */
  address: string
  ip: string
  os: string
  online: boolean
  latencyMs?: number
}

type StatusNode = {
  HostName?: unknown
  DNSName?: unknown
  OS?: unknown
  Online?: unknown
  TailscaleIPs?: unknown
  Tags?: unknown
}

type Status = {
  BackendState?: unknown
  CurrentTailnet?: { MagicDNSEnabled?: unknown } | null
  Peer?: Record<string, StatusNode | null> | null
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

/** Parses `tailscale status --json`; anything unusable yields no peers. */
export function parseTailscaleStatus(json: string): TailscalePeer[] {
  let status: Status | null
  try {
    status = JSON.parse(json)
  } catch {
    return []
  }
  if (status?.BackendState !== 'Running') {
    return []
  }
  const magicDns = status.CurrentTailnet?.MagicDNSEnabled !== false
  const peers: TailscalePeer[] = []
  for (const node of Object.values(status.Peer ?? {})) {
    // Mullvad exit nodes are listed as peers but can never be SSH hosts.
    if (!node || (Array.isArray(node.Tags) && node.Tags.includes('tag:mullvad-exit-node'))) {
      continue
    }
    const ips = Array.isArray(node.TailscaleIPs) ? node.TailscaleIPs.map(text).filter(Boolean) : []
    const ip = ips.find((candidate) => candidate.includes('.')) ?? ips[0]
    if (!ip) {
      continue
    }
    const dnsName = text(node.DNSName).replace(/\.$/, '')
    peers.push({
      // Why: phones report HostName "localhost", while the DNS label is unique.
      hostname: dnsName.split('.')[0] || text(node.HostName) || ip,
      address: (magicDns && dnsName) || ip,
      ip,
      os: text(node.OS),
      online: node.Online === true
    })
  }
  return peers.sort(
    (a, b) => Number(b.online) - Number(a.online) || a.hostname.localeCompare(b.hostname)
  )
}
