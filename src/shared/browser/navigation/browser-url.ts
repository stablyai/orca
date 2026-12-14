import { ORCA_BROWSER_BLANK_URL } from '../browser-blank-page'
import { kagiQueryWithoutToken } from './kagi-token-query'
import { browserFilePathToUrl, isAbsoluteFilesystemPathInput } from './browser-file-path-url'
import { isHttpDefaultLocalHostname, isHttpDefaultLocalIpv6 } from './http-default-local-host'
import { isSearchableUnknownSchemeInput } from './unknown-scheme-search'
import { isCanonicalIpv4Loopback } from '../../network/loopback-address'
import { encodeWellFormedURIComponent } from '../../text/well-formed-uri-component'

const LOCAL_ADDRESS_PATTERN =
  /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[[0-9a-f:.]+\])(?::\d+)?(?:[/?#].*)?$/i

// Treat dotted domain-like inputs as navigation; bare prose such as react hooks remains search.
const LOOKS_LIKE_URL_PATTERN = /^[^\s]+\.[a-z]{2,}(\/.*)?$/i
// Single-label internal hosts with an explicit path, query, or fragment (e.g. intranet/docs?token=x, go/design) must navigate rather than leak to search; a bare `?` or `#` (why?, c#) stays a search.
const SINGLE_LABEL_HOST_URL_PATTERN =
  /^(?=[a-z0-9-]{0,62}[a-z])[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\/.*|\?[^\s]+|#[^\s]+)$/i

// Bare 2-3 part numbers (2.5, 1.2.3) are queries as in Chrome, not IPv4 shorthand (2.0.0.5); 127.x loopback shorthand still navigates.
const SHORT_DOTTED_NUMBER_PATTERN = /^(?!127\.)\d+\.\d+(?:\.\d+)?$/

export { isAbsoluteFilesystemPathInput }

export type SearchEngine = 'google' | 'duckduckgo' | 'bing' | 'kagi'

export type SearchUrlOptions = {
  kagiSessionLink?: string | null
}

export const SEARCH_ENGINE_LABELS: Record<SearchEngine, string> = {
  google: 'Google',
  duckduckgo: 'DuckDuckGo',
  bing: 'Bing',
  kagi: 'Kagi'
}

const SEARCH_ENGINE_URLS: Record<SearchEngine, string> = {
  google: 'https://www.google.com/search?q=',
  duckduckgo: 'https://duckduckgo.com/?q=',
  bing: 'https://www.bing.com/search?q=',
  kagi: 'https://kagi.com/search?q='
}

export const DEFAULT_SEARCH_ENGINE: SearchEngine = 'google'

export function classifySchemeLessLocalDevAddress(rawInput: string): URL | null {
  const trimmed = rawInput.trim()
  if (!LOCAL_ADDRESS_PATTERN.test(trimmed)) {
    return null
  }
  try {
    const url = new URL(`http://${trimmed}`)
    // Public IPv6 literals and explicit port 443 need https like IPv4; only loopback and private ranges default to http.
    return url.hostname.startsWith('[') &&
      (url.port === '443' || !isHttpDefaultLocalIpv6(url.hostname))
      ? new URL(`https://${trimmed}`)
      : url
  } catch {
    return null
  }
}

function normalizeCertificateHostname(hostname: string): string {
  const lower = hostname.trim().toLowerCase()
  const unbracketed = lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower
  return unbracketed.endsWith('.') ? unbracketed.slice(0, -1) : unbracketed
}

function isValidDnsName(name: string): boolean {
  if (name.length === 0 || name.length > 253) {
    return false
  }
  return name
    .split('.')
    .every(
      (label) =>
        label.length > 0 && label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)
    )
}

/** Avoids parsing a dotted host and port as a scheme; local names and private IPv4 default to HTTP. */
function classifySchemeLessDomainPortAddress(input: string): URL | null {
  const match = /^([^\s/\\:@?#]+):\d+(?:[/?#].*)?$/.exec(input)
  if (!match || !match[1].includes('.')) {
    return null
  }
  try {
    const url = new URL(`https://${input}`)
    const hostname = normalizeCertificateHostname(url.hostname)
    if (!isValidDnsName(hostname)) {
      return null
    }
    // The parser drops a default port, so an empty one here means the input named 443.
    return url.port !== '' && isHttpDefaultLocalHostname(hostname)
      ? new URL(`http://${input}`)
      : url
  } catch {
    return null
  }
}

export function isEligibleLocalCertificateHost(hostname: string): boolean {
  const normalized = normalizeCertificateHostname(hostname)
  if (normalized === '::1' || isCanonicalIpv4Loopback(normalized)) {
    return true
  }
  if (!isValidDnsName(normalized)) {
    return false
  }
  return normalized === 'localhost' || normalized.endsWith('.localhost')
}

export function isWildcardBindHost(hostname: string): boolean {
  const normalized = normalizeCertificateHostname(hostname)
  return normalized === '0.0.0.0' || normalized === '::'
}

export function toSecureCertificateEndpoint(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'wss:') {
      return null
    }
    const normalizedHostname = normalizeCertificateHostname(parsed.hostname)
    if (!normalizedHostname) {
      return null
    }
    const endpointHost = normalizedHostname.includes(':')
      ? `[${normalizedHostname}]`
      : normalizedHostname
    return `https://${endpointHost}:${parsed.port || '443'}`
  } catch {
    return null
  }
}

// Offer remote-page external opening only for public URLs; remote loopback is unreachable from the desktop browser.
export function resolveRemoteFailureExternalUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl)
    if (isWildcardBindHost(parsed.hostname) || isEligibleLocalCertificateHost(parsed.hostname)) {
      return null
    }
  } catch {
    return null
  }
  return normalizeExternalBrowserUrl(rawUrl)
}

export function normalizeKagiSessionLink(rawLink: string): string | null {
  const trimmed = rawLink.trim()
  if (!trimmed) {
    return null
  }
  try {
    const parsed = new URL(trimmed)
    const hostname = parsed.hostname.toLowerCase()
    const token = parsed.searchParams.get('token')?.trim()
    // Reject credentials/nondefault ports in saved Kagi session URLs; accept /search and /search/ emitted by settings.
    const pathOk = parsed.pathname === '/search' || parsed.pathname === '/search/'
    if (
      parsed.protocol !== 'https:' ||
      (hostname !== 'kagi.com' && hostname !== 'www.kagi.com') ||
      !pathOk ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.port !== '' ||
      !token
    ) {
      return null
    }
    parsed.searchParams.delete('q')
    // Collapse duplicate token params so Kagi receives one bearer value per search.
    parsed.searchParams.set('token', token)
    parsed.hash = ''
    return parsed.toString()
  } catch {
    return null
  }
}

export function redactKagiSessionToken(rawUrl: string): string {
  const queryIndex = rawUrl.indexOf('?')
  if (queryIndex === -1) {
    return rawUrl
  }
  // Fast-path only plain ASCII prefixes that cannot normalize to kagi.com via percent-decoding or IDNA.
  const prefix = rawUrl.slice(0, queryIndex)
  if (!/[%\t\r\n\u0080-\uffff]/.test(prefix) && !/kagi\.com/i.test(prefix)) {
    return rawUrl
  }
  try {
    const parsed = new URL(normalizeBrowserNavigationUrl(rawUrl) ?? rawUrl)
    const hostname = parsed.hostname.toLowerCase()
    if (
      parsed.protocol === 'https:' &&
      (hostname === 'kagi.com' || hostname === 'www.kagi.com') &&
      parsed.searchParams.has('token')
    ) {
      // Strip Kagi bearer tokens before display, history or persisted tab state, keeping the
      // rest of the query as written; an undecodable query falls back to re-serializing it.
      const kept = kagiQueryWithoutToken(parsed.search)
      if (kept === null) {
        parsed.searchParams.delete('token')
      } else {
        parsed.search = kept
      }
      return parsed.toString()
    }
  } catch {
    // Keep non-URL inputs unchanged.
  }
  return rawUrl
}

function buildKagiSessionSearchUrl(
  query: string,
  sessionLink: string | null | undefined
): string | null {
  const normalized = sessionLink ? normalizeKagiSessionLink(sessionLink) : null
  if (!normalized) {
    return null
  }
  const parsed = new URL(normalized)
  parsed.searchParams.set('q', query)
  return parsed.toString()
}

export function buildSearchUrl(
  query: string,
  engine: SearchEngine = DEFAULT_SEARCH_ENGINE,
  options: SearchUrlOptions = {}
): string {
  if (engine === 'kagi') {
    const sessionSearchUrl = buildKagiSessionSearchUrl(query, options.kagiSessionLink)
    if (sessionSearchUrl) {
      return sessionSearchUrl
    }
  }
  return `${SEARCH_ENGINE_URLS[engine]}${encodeWellFormedURIComponent(query)}`
}

export function looksLikeSearchQuery(input: string): boolean {
  return (
    input.includes(' ') ||
    SHORT_DOTTED_NUMBER_PATTERN.test(input) ||
    (!LOOKS_LIKE_URL_PATTERN.test(input) &&
      !SINGLE_LABEL_HOST_URL_PATTERN.test(input) &&
      !input.includes('.') &&
      !input.includes(':'))
  )
}

export type BrowserNavigationTarget = {
  url: string
  isSearch: boolean
}

export function resolveBrowserNavigationTarget(
  rawUrl: string,
  searchEngine?: SearchEngine | null,
  options: SearchUrlOptions = {}
): BrowserNavigationTarget | null {
  const trimmed = rawUrl.trim()
  if (trimmed.length === 0 || trimmed === 'about:blank' || trimmed === ORCA_BROWSER_BLANK_URL) {
    return { url: ORCA_BROWSER_BLANK_URL, isSearch: false }
  }
  const localDevAddress = classifySchemeLessLocalDevAddress(trimmed)
  if (localDevAddress) {
    return { url: localDevAddress.toString(), isSearch: false }
  }
  const fileUrl = browserFilePathToUrl(trimmed)
  if (fileUrl) {
    return { url: fileUrl, isSearch: false }
  }
  const domainPortAddress = classifySchemeLessDomainPortAddress(trimmed)
  if (domainPortAddress) {
    return { url: domainPortAddress.toString(), isSearch: false }
  }

  // Only address bars opt into search fallback; main navigation/webview validation must reject non-URLs.
  const searchEnabled = searchEngine !== undefined
  try {
    const parsed = new URL(trimmed)
    // Allow local file previews only in sandboxed guests (no Node, isolated context, web security); continue rejecting javascript/arbitrary data schemes.
    if (
      parsed.protocol === 'http:' ||
      parsed.protocol === 'https:' ||
      parsed.protocol === 'file:'
    ) {
      return { url: parsed.toString(), isSearch: false }
    }
    return searchEnabled && isSearchableUnknownSchemeInput(trimmed, parsed)
      ? {
          url: buildSearchUrl(trimmed, searchEngine ?? DEFAULT_SEARCH_ENGINE, options),
          isSearch: true
        }
      : null
  } catch {
    try {
      const withScheme = new URL(`https://${trimmed}`)
      if (!searchEnabled || !looksLikeSearchQuery(trimmed)) {
        const hostname = normalizeCertificateHostname(withScheme.hostname)
        const url =
          isValidDnsName(hostname) && isHttpDefaultLocalHostname(hostname)
            ? new URL(`http://${trimmed}`).toString()
            : withScheme.toString()
        return { url, isSearch: false }
      }
    } catch {
      // Not a valid URL even with https:// prefix
    }
    return searchEnabled
      ? {
          url: buildSearchUrl(trimmed, searchEngine ?? DEFAULT_SEARCH_ENGINE, options),
          isSearch: true
        }
      : null
  }
}

export function normalizeBrowserNavigationUrl(
  rawUrl: string,
  searchEngine?: SearchEngine | null,
  options: SearchUrlOptions = {}
): string | null {
  return resolveBrowserNavigationTarget(rawUrl, searchEngine, options)?.url ?? null
}

export function normalizeExternalBrowserUrl(rawUrl: string): string | null {
  const normalized = normalizeBrowserNavigationUrl(rawUrl)
  if (normalized === null || normalized === ORCA_BROWSER_BLANK_URL) {
    return null
  }
  // OS handoff accepts HTTP(S) only; file URLs stay in sandboxed previews so remote pages cannot open arbitrary Finder/Explorer paths.
  if (normalized.startsWith('file:')) {
    return null
  }
  return normalized
}
