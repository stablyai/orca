export type DiscoveryUrlOptions = {
  /** The user enabled HTTP for this loopback development instance. */
  allowLoopbackHttp: boolean
  /** Base URLs carry no query or fragment; other advertised URLs may. */
  allowQueryAndFragment?: boolean
  /** A base URL may name an origin or a path prefix, never a trailing slash. */
  rejectTrailingSlash?: boolean
}

export type ParsedDiscoveryUrl = { ok: true; url: URL } | { ok: false; reason: string }

/**
 * The only loopback hosts are the literal IPv4 127.0.0.0/8 range and `::1`;
 * no hostname resolves to loopback for this exception.
 */
export function isLoopbackHostname(hostname: string): boolean {
  if (hostname === '[::1]' || hostname === '::1') {
    return true
  }
  const parts = hostname.split('.')
  return (
    parts.length === 4 &&
    parts[0] === '127' &&
    parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
  )
}

export function parseDiscoveryUrl(value: string, options: DiscoveryUrlOptions): ParsedDiscoveryUrl {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return { ok: false, reason: 'must be an absolute URL' }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, reason: 'must use HTTPS' }
  }
  if (
    url.protocol === 'http:' &&
    !(options.allowLoopbackHttp && isLoopbackHostname(url.hostname))
  ) {
    return { ok: false, reason: 'must use HTTPS unless it is an enabled loopback instance' }
  }
  if (url.username !== '' || url.password !== '') {
    return { ok: false, reason: 'must not contain userinfo' }
  }
  if (!options.allowQueryAndFragment && (url.search !== '' || url.hash !== '')) {
    return { ok: false, reason: 'must not contain a query or fragment' }
  }
  if (options.rejectTrailingSlash && url.pathname.length > 1 && url.pathname.endsWith('/')) {
    return { ok: false, reason: 'must not end with a slash' }
  }
  return { ok: true, url }
}

/** Origin comparison uses the URL parser's normalization, never raw strings. */
export function parseOrigin(value: string): string | null {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (
    (url.protocol !== 'https:' && url.protocol !== 'http:') ||
    url.username !== '' ||
    url.password !== ''
  ) {
    return null
  }
  return url.origin
}
