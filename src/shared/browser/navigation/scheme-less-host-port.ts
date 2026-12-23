import { isHttpDefaultLocalHostname } from './http-default-local-host'

export function normalizeCertificateHostname(hostname: string): string {
  const lower = hostname.trim().toLowerCase()
  const unbracketed = lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower
  return unbracketed.endsWith('.') ? unbracketed.slice(0, -1) : unbracketed
}

const INTERNAL_HOST_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?$/

function isValidNavigationHostname(name: string): boolean {
  if (name.length === 0 || name.length > 253) {
    return false
  }
  return name
    .split('.')
    .every(
      (label) => label.length > 0 && label.length <= 63 && INTERNAL_HOST_LABEL_PATTERN.test(label)
    )
}

export function isValidDnsName(name: string): boolean {
  return !name.includes('_') && isValidNavigationHostname(name)
}

export function defaultLocalNavigationUrl(input: string, https: URL): URL {
  const host = normalizeCertificateHostname(https.hostname)
  // Keep the stricter host rule for addresses containing user information.
  const validHost = https.username || https.password ? isValidDnsName : isValidNavigationHostname
  if (!isHttpDefaultLocalHostname(host) || !validHost(host)) {
    return https
  }
  // The HTTPS parser drops an explicit port 443. Check it on the HTTP candidate.
  const local = new URL(`http://${input}`)
  return local.port === '443' ? https : local
}

// Schemes whose `scheme:digits` form is a real URI (tel:911) or must stay rejected (javascript:1), never a host.
const NON_HOST_SCHEME_LABELS = new Set([
  'about',
  'blob',
  'callto',
  'data',
  'fax',
  'file',
  'ftp',
  'http',
  'https',
  'javascript',
  'mailto',
  'mms',
  'sip',
  'sips',
  'sms',
  'tel',
  'urn',
  'view-source',
  'ws',
  'wss'
])

// Times, ratios and port mappings (10:30, 16:9, 8080:80) are queries, not IPv4 shorthand (0.0.0.10:30): up to seven digits
// always expand into the unusable 0.0.0.0/8. 0:3000 still opens 0.0.0.0.
const NUMBER_PAIR_PATTERN = /^(?!0:)\d{1,7}:\d+$/

export function isTypedNumberPair(input: string): boolean {
  return NUMBER_PAIR_PATTERN.test(input)
}

/**
 * Avoids parsing a host and port as a scheme (`devbox:3000` would otherwise read as scheme
 * `devbox:`). Local names and private IPv4 default to HTTP; typed single-label hosts do too.
 */
export function classifySchemeLessDomainPortAddress(
  input: string,
  options: { allowSingleLabelHost: boolean }
): URL | null {
  const match = /^([^\s/\\:@?#]+):\d+(?:[/?#].*)?$/.exec(input)
  if (!match) {
    return null
  }
  // A typed single label needs more than one character (`c:80` reads like a drive letter) and must
  // not be a scheme like `tel:911`.
  const label = match[1]
  if (
    !label.includes('.') &&
    (!options.allowSingleLabelHost ||
      label.length < 2 ||
      isTypedNumberPair(input) ||
      NON_HOST_SCHEME_LABELS.has(label.toLowerCase()))
  ) {
    return null
  }
  try {
    const url = new URL(`https://${input}`)
    const hostname = normalizeCertificateHostname(url.hostname)
    if (!isValidNavigationHostname(hostname)) {
      return null
    }
    // A single-label name is never a public host (dev servers, NAS, intranet boxes). Check the raw parsed
    // hostname: the parser rewrites 0x08080808 to dotted 8.8.8.8, and `devbox.:3000` stays absolute.
    const singleLabelHost = options.allowSingleLabelHost && !url.hostname.includes('.')
    // The parser drops a default port, so an empty one here means the input named 443.
    return url.port !== '' && (singleLabelHost || isHttpDefaultLocalHostname(hostname))
      ? new URL(`http://${input}`)
      : url
  } catch {
    return null
  }
}
