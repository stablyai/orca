export type BrowserLinkUnavailableReason = 'https_only_required' | 'https_only_unreadable'

export const BROWSER_LINK_HTTPS_ONLY_GUIDANCE =
  'Browser link withheld because HTTPS-only browser links are required and this endpoint is plain HTTP outside loopback. ' +
  'Configure an HTTPS endpoint (a wss:// custom address or reverse proxy) or use an authenticated tunnel that terminates on loopback, such as an SSH port-forward. ' +
  'The access link still works for Orca clients.'

export const BROWSER_LINK_HTTPS_POLICY_UNREADABLE_GUIDANCE =
  'Browser link withheld because Orca could not read the HTTPS-only browser links setting and this endpoint is plain HTTP outside loopback. ' +
  'Restart Orca and create a new link, or use an HTTPS endpoint. The access link still works for Orca clients.'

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

// Raw C0 controls, space, and DEL are checked before parsing because the URL parser
// silently strips or normalizes tab/newline/carriage-return sequences.
export function hasRawControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0)
    if (code <= 0x20 || code === 0x7f) {
      return true
    }
  }
  return false
}

export function isWellFormedText(value: string): boolean {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: value is a string; only the typeof-checked optional isWellFormed member is read.
  const candidate = value as string & { isWellFormed?: () => boolean }
  if (typeof candidate.isWellFormed === 'function') {
    return candidate.isWellFormed()
  }
  try {
    encodeURIComponent(value)
    return true
  } catch {
    return false
  }
}

// Only http/https URLs are browser links; ws/wss endpoints must be converted first.
export function classifyBrowserLinkUrl(
  urlString: string
): { scheme: BrowserLinkScheme; hostname: string } | null {
  if (hasRawControlCharacters(urlString) || !isWellFormedText(urlString)) {
    return null
  }
  let url: URL
  try {
    url = new URL(urlString)
  } catch {
    return null
  }
  if (
    !url.hostname ||
    url.username ||
    url.password ||
    url.hash ||
    url.port === '0' ||
    (url.protocol !== 'http:' && url.protocol !== 'https:')
  ) {
    return null
  }
  return { scheme: url.protocol === 'https:' ? 'https' : 'http', hostname: url.hostname }
}

// Generated browser links carry exactly one pairing fragment; validate the suffix
// before stripping so empty or duplicate fields and smuggled controls cannot hide in it.
function isValidPairingFragment(fragment: string): boolean {
  if (!fragment.startsWith('pairing=')) {
    return false
  }
  const value = fragment.slice('pairing='.length)
  if (!value || value.includes('#') || value.includes('&')) {
    return false
  }
  if (hasRawControlCharacters(value) || !isWellFormedText(value)) {
    return false
  }
  let decoded: string
  try {
    decoded = decodeURIComponent(value)
  } catch {
    return false
  }
  return !hasRawControlCharacters(decoded) && isWellFormedText(decoded)
}

export function stripBrowserLinkPairingFragment(browserLinkUrl: string): string {
  const hashIndex = browserLinkUrl.indexOf('#')
  const fragment = hashIndex !== -1 ? browserLinkUrl.slice(hashIndex + 1) : ''
  return isValidPairingFragment(fragment) ? browserLinkUrl.slice(0, hashIndex) : browserLinkUrl
}

// Loopback stays allowed over HTTP so local browser use and loopback-terminating tunnels keep working.
export function isBrowserLinkAllowedForUrl(browserLinkUrl: string, httpsOnly: boolean): boolean {
  const classified = classifyBrowserLinkUrl(stripBrowserLinkPairingFragment(browserLinkUrl))
  if (!classified) {
    return false
  }
  if (!httpsOnly || classified.scheme === 'https') {
    return true
  }
  return isLiteralLoopbackHostname(classified.hostname)
}
