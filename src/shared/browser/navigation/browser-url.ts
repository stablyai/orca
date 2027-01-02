import { ORCA_BROWSER_BLANK_URL } from '../browser-blank-page'
import { kagiQueryWithoutToken } from './kagi-token-query'
import { browserFilePathToUrl, isAbsoluteFilesystemPathInput } from './browser-file-path-url'
import { isHttpDefaultLocalHostname, isHttpDefaultLocalIpv6 } from './http-default-local-host'
import { withoutPastedUrlWrapping } from './pasted-url-wrapping'
import {
  classifySchemeLessDomainPortAddress,
  isTypedNumberPair,
  isValidDnsName,
  normalizeCertificateHostname
} from './scheme-less-host-port'
import { isSearchableUnknownSchemeInput } from './unknown-scheme-search'
import { withoutPastedWindowsPathWrapping } from '../../file-access/typed-wsl-host-path'
import { isCanonicalIpv4Loopback } from '../../network/loopback-address'
import { encodeWellFormedURIComponent } from '../../text/well-formed-uri-component'

const LOCAL_ADDRESS_PATTERN =
  /^(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|\[[0-9a-f:.]+\])(?::\d+)?(?:[/?#].*)?$/i
export const LOCAL_DOMAIN_PATTERN =
  /^[^\s/\\:@?#%]{1,253}\.local(?:host)?\.?(?::\d+)?(?:[/?#][^\s\\]*)?$/i

// URL accepts punctuation in hosts like console.log(). Internal names can include underscores.
const INVALID_BARE_HOST = /^\.|\.\.|[^a-z0-9._-]/
const URL_COMPONENT = /[/:?#@\\]/
// No TLD mixes a non-Latin script with digits or Latin letters, so 6.25전쟁 and node.js란 are queries; 네이버.한국 still opens.
const MIXED_SCRIPT_TLD =
  /(?:^|[.。．｡])(?=[^.。．｡]*[\p{Nd}\p{Script=Latin}])(?=[^.。．｡]*(?!\p{Script=Latin})\p{L})[^.。．｡%]+[.。．｡]?$/u

// No public domain ends like node.js, report.pdf, 1.5em, v1.0.0-beta or 1.2.x. Real endings (.md, .py, .rs, .sh, .zip) are left out.
const FILE_OR_MEASURE_NAME =
  /\.(?:[cm]?[jt]s|[jt]sx|jsonc?|html?|css|s[ac]ss|less|vue|svelte|mdx|ipynb|rb|go|kt|swift|[ch]pp|php|sql|toml|ya?ml|xml|ini|csv|txt|log|lock|pdf|docx?|xlsx?|pptx?|png|jpe?g|gif|svg|webp|bmp|ico|mp[34]|gz|tar|tgz|jar|wasm|bat|exe|dll)\.?$|^[-v]?\d[\w-]*(?:\.\d[\w-]*)*\.\d+[a-z_-][\w-]*\.?$|^v?\d+(?:\.\d+)*(?:\.x)+\.?$/

// Treat dotted domain-like inputs as navigation; bare prose such as react hooks remains search.
const LOOKS_LIKE_URL_PATTERN = /^[^\s]+\.[a-z]{2,}(\/.*)?$/i
// CJK keyboards type 。 for a dot; every label must be ASCII so sentences like 你好。thanks remain searches.
const CJK_DOTTED_HOST_URL_PATTERN =
  /^[a-z0-9_-]+(?:[.\u3002\uff0e\uff61][a-z0-9_-]+)*[.\u3002\uff0e\uff61](?:[a-z]{2,}|xn--[a-z0-9-]+)(?:[/?#].*)?$/i
// host/a/b/c/Release Notes/v2.md: `github.com/owner/repo how to use req/res` and a second host after a space stay searches.
const SPACED_FOLDER_PATH_PATTERN =
  /^[^\s/?#]+(?:\/[^\s/?#]+){3,}(?: (?!(?:[^\s/]+(?:\.[a-z]{2,}|:\d+)|localhost|(?:\d+\.){3}\d+)\/)[^\s/?#]+(?:\/[^\s/?#]+)+)+\/?(?:[?#]\S+)?$/i
// Single-label internal hosts with an explicit path, query, or fragment (e.g. intranet/docs?token=x, go/design) must navigate rather than leak to search; a bare `?` or `#` (why?, c#) stays a search.
const SINGLE_LABEL_HOST_URL_PATTERN =
  /^(?=[a-z0-9-]{0,62}[a-z])[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\/.*|\?[^\s]+|#[^\s]+)$/i

// Bare 2-3 part numbers (2.5, 1.2.3) are queries as in Chrome, not IPv4 shorthand (2.0.0.5); 127.x loopback shorthand still navigates.
const SHORT_DOTTED_NUMBER_PATTERN = /^(?!127\.)\d+\.\d+(?:\.\d+)?$/
const NUMERIC_FRACTION_PATTERN =
  /^(?!127\.)[+-]?(?:\d+(?:\.\d*)?|\.\d+)\/[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/

// Code names like std::vector or File::open parse as a scheme. A hex-only start may be IPv6, and URL separators may carry private data.
export const SCOPED_CODE_NAME =
  /^(?![\da-f:]+(?:[^\w:]|$))[a-z_]\w*(?:::[a-z_~<*{$[][^\s:/\\?#@%=]*)+\??$|^file::[a-z_].*\s/i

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

export function classifySchemeLessLocalDevAddress(
  rawInput: string,
  includeLocalDomains = false
): URL | null {
  const trimmed = rawInput.trim()
  if (
    !LOCAL_ADDRESS_PATTERN.test(trimmed) &&
    !(includeLocalDomains && LOCAL_DOMAIN_PATTERN.test(trimmed))
  ) {
    return null
  }
  try {
    const url = new URL(`http://${trimmed}`)
    const ipv6 = url.hostname.startsWith('[')
    const host = normalizeCertificateHostname(url.hostname)
    if (
      !ipv6 &&
      host !== 'localhost' &&
      !(isValidDnsName(host) && isHttpDefaultLocalHostname(host))
    ) {
      return null
    }
    return url.port === '443' || (ipv6 && !isHttpDefaultLocalIpv6(url.hostname))
      ? new URL(`https://${trimmed}`)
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

function hasDottedHostQueryBeforeSpace(input: string, firstSpace: number): boolean {
  const queryIndex = input.indexOf('?')
  const fragmentIndex = input.indexOf('#')
  return (
    queryIndex !== -1 &&
    queryIndex < firstSpace &&
    (fragmentIndex === -1 || firstSpace < fragmentIndex) &&
    CJK_DOTTED_HOST_URL_PATTERN.test(input.slice(0, queryIndex)) &&
    /(?:^|&)[^\s&=]+=/.test(input.slice(queryIndex + 1, firstSpace))
  )
}

function hasDottedHostPathWithSpacedFolder(input: string): boolean {
  const host = input.slice(0, input.indexOf('/'))
  return (
    SPACED_FOLDER_PATH_PATTERN.test(input) &&
    CJK_DOTTED_HOST_URL_PATTERN.test(host) &&
    !FILE_OR_MEASURE_NAME.test(host)
  )
}

function looksLikeSearchQuery(input: string): boolean {
  const firstSpace = input.indexOf(' ')
  return (
    (firstSpace !== -1 &&
      !hasDottedHostQueryBeforeSpace(input, firstSpace) &&
      !hasDottedHostPathWithSpacedFolder(input)) ||
    SHORT_DOTTED_NUMBER_PATTERN.test(input) ||
    NUMERIC_FRACTION_PATTERN.test(input) ||
    isTypedNumberPair(input) ||
    (!LOOKS_LIKE_URL_PATTERN.test(input) &&
      !CJK_DOTTED_HOST_URL_PATTERN.test(input) &&
      !SINGLE_LABEL_HOST_URL_PATTERN.test(input) &&
      !input.includes('.') &&
      !input.includes(':'))
  )
}

type BrowserNavigationTarget = {
  url: string
  isSearch: boolean
}

function openTarget(url: string): BrowserNavigationTarget {
  return { url, isSearch: false }
}

function parseUrlOrNull(url: string): URL | null {
  try {
    return new URL(url)
  } catch {
    return null
  }
}

/** Whether typed text that parses only with `https://` in front is an address rather than words to search. */
function isTypedSchemeLessAddress(input: string, withHttps: URL): boolean {
  if (looksLikeSearchQuery(input)) {
    return false
  }
  // Keep URL components out of the bare-host search fallback.
  if (URL_COMPONENT.test(input)) {
    return true
  }
  const { hostname } = withHttps
  return !(
    INVALID_BARE_HOST.test(hostname) ||
    FILE_OR_MEASURE_NAME.test(hostname) ||
    MIXED_SCRIPT_TLD.test(input)
  )
}

/** Local host names open over http, everything else over https. */
function withDefaultScheme(input: string, https: URL): URL {
  const hostname = normalizeCertificateHostname(https.hostname)
  if (!isValidDnsName(hostname) || !isHttpDefaultLocalHostname(hostname)) {
    return https
  }
  const http = new URL(`http://${input}`)
  // Only the HTTP parse retains an explicit port 443.
  return http.port === '443' ? https : http
}

export function resolveBrowserNavigationTarget(
  rawUrl: string,
  searchEngine?: SearchEngine | null,
  options: SearchUrlOptions = {}
): BrowserNavigationTarget | null {
  const trimmed = rawUrl.trim()
  if (trimmed.length === 0 || trimmed === 'about:blank' || trimmed === ORCA_BROWSER_BLANK_URL) {
    return openTarget(ORCA_BROWSER_BLANK_URL)
  }
  const localDevAddress = classifySchemeLessLocalDevAddress(trimmed)
  if (localDevAddress) {
    return openTarget(localDevAddress.toString())
  }
  // Only address bars opt into search fallback; main navigation/webview validation must reject non-URLs.
  const searchEnabled = searchEngine !== undefined
  const searchOrReject = (): BrowserNavigationTarget | null =>
    searchEnabled
      ? {
          url: buildSearchUrl(trimmed, searchEngine ?? DEFAULT_SEARCH_ENGINE, options),
          isSearch: true
        }
      : null
  // Typed input only: Explorer's "Copy as path" puts a Windows path in quotes.
  const fileUrl = browserFilePathToUrl(
    searchEnabled ? withoutPastedWindowsPathWrapping(trimmed) : trimmed
  )
  if (fileUrl) {
    return openTarget(fileUrl)
  }
  if (searchEnabled && SCOPED_CODE_NAME.test(trimmed)) {
    return searchOrReject()
  }
  // Typed input only: guest navigation guards must keep `zoommtg:12345` an app launch.
  const domainPortAddress = classifySchemeLessDomainPortAddress(trimmed, {
    typedInput: searchEnabled
  })
  if (domainPortAddress) {
    return openTarget(domainPortAddress.toString())
  }
  // Typed input only: a URL copied out of JSON, code or Markdown keeps its quotes or brackets.
  const parsed = parseUrlOrNull(searchEnabled ? withoutPastedUrlWrapping(trimmed) : trimmed)
  if (parsed) {
    // Allow local file previews only in sandboxed guests (no Node, isolated context, web security); continue rejecting javascript/arbitrary data schemes.
    if (
      parsed.protocol === 'http:' ||
      parsed.protocol === 'https:' ||
      parsed.protocol === 'file:'
    ) {
      return openTarget(parsed.toString())
    }
    return searchEnabled && isSearchableUnknownSchemeInput(trimmed, parsed)
      ? searchOrReject()
      : null
  }
  const withHttps = parseUrlOrNull(`https://${trimmed}`)
  if (withHttps && (!searchEnabled || isTypedSchemeLessAddress(trimmed, withHttps))) {
    return openTarget(withDefaultScheme(trimmed, withHttps).toString())
  }
  return searchOrReject()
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
