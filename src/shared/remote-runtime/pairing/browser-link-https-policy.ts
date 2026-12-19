export type BrowserLinkUnavailableReason = 'https_only_required'

export const BROWSER_LINK_HTTPS_ONLY_GUIDANCE =
  'Browser link withheld because HTTPS-only browser links are required and this endpoint is plain HTTP outside loopback. ' +
  'Configure an HTTPS endpoint (a wss:// custom address or reverse proxy) or use an authenticated tunnel that terminates on loopback, such as an SSH port-forward. ' +
  'The access link still works for Orca clients.'

export type BrowserLinkScheme = 'http' | 'https'

// Fail closed: only an explicit false or an absent value means off, so a malformed
// persisted value cannot silently re-enable plain-HTTP browser links.
export function isRuntimePairingHttpsOnlyEnabled(value: unknown): boolean {
  return value !== undefined && value !== false
}

function isLoopbackIpv4Octets(octets: readonly number[]): boolean {
  return (
    octets.length === 4 && octets.every((octet) => octet >= 0 && octet <= 255) && octets[0] === 127
  )
}

function parseIpv4Octets(text: string): number[] | null {
  const match = text.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  return match ? match.slice(1).map(Number) : null
}

// DNS aliases can resolve off-host, so only literal loopback forms (plus the OS-resolved
// localhost names) qualify; URL parsing already canonicalizes literal IP oddities.
function isLiteralLoopbackHostname(hostname: string): boolean {
  const normalized = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
  if (normalized === 'localhost' || normalized.endsWith('.localhost')) {
    return true
  }
  if (normalized === '::1') {
    return true
  }
  const dottedMapped = normalized.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/)
  if (dottedMapped) {
    const octets = parseIpv4Octets(dottedMapped[1]!)
    return octets !== null && isLoopbackIpv4Octets(octets)
  }
  // Only IPv4-mapped ::ffff/96 forms qualify; deprecated IPv4-compatible ::/96 embeddings do not.
  const embedded = normalized.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
  if (embedded) {
    const high = Number.parseInt(embedded[1]!, 16)
    const low = Number.parseInt(embedded[2]!, 16)
    return isLoopbackIpv4Octets([high >> 8, high & 0xff, low >> 8, low & 0xff])
  }
  const octets = parseIpv4Octets(normalized)
  return octets !== null && isLoopbackIpv4Octets(octets)
}

// Only http/https URLs are browser links; ws/wss endpoints must be converted first.
export function classifyBrowserLinkUrl(
  urlString: string
): { scheme: BrowserLinkScheme; hostname: string } | null {
  let url: URL
  try {
    url = new URL(urlString)
  } catch {
    return null
  }
  if (url.protocol === 'http:') {
    return { scheme: 'http', hostname: url.hostname }
  }
  if (url.protocol === 'https:') {
    return { scheme: 'https', hostname: url.hostname }
  }
  return null
}

// Loopback stays allowed over HTTP so local browser use and loopback-terminating tunnels keep working.
export function isBrowserLinkAllowedForUrl(browserLinkUrl: string, httpsOnly: boolean): boolean {
  const classified = classifyBrowserLinkUrl(browserLinkUrl)
  if (!classified) {
    return false
  }
  if (!httpsOnly || classified.scheme === 'https') {
    return true
  }
  return isLiteralLoopbackHostname(classified.hostname)
}
