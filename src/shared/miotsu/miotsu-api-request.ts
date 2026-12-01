export type MiotsuApiRequestUrlResult = { ok: true; url: string } | { ok: false; reason: string }

/**
 * Joins an operation path to `api.baseUrl` and verifies that URL normalization did not escape the
 * base path. Dot segments are rejected before the URL parser can collapse them. REQ-107.
 */
export function resolveMiotsuApiRequestUrl(
  apiBaseUrl: string,
  requestPath: string
): MiotsuApiRequestUrlResult {
  let base: URL
  try {
    base = new URL(apiBaseUrl)
  } catch {
    return { ok: false, reason: 'api.baseUrl must be an absolute URL' }
  }
  if (base.protocol !== 'https:' && base.protocol !== 'http:') {
    return { ok: false, reason: 'api.baseUrl must use HTTPS' }
  }
  if (base.username !== '' || base.password !== '' || base.search !== '' || base.hash !== '') {
    return { ok: false, reason: 'api.baseUrl must not carry userinfo, a query or a fragment' }
  }
  if (!requestPath.startsWith('/')) {
    return { ok: false, reason: 'request path must start with "/"' }
  }
  if (requestPath.includes('#') || requestPath.includes('\\')) {
    return { ok: false, reason: 'request path must not carry a fragment or a backslash' }
  }
  const pathEnd = requestPath.indexOf('?')
  const pathOnly = pathEnd === -1 ? requestPath : requestPath.slice(0, pathEnd)
  const query = pathEnd === -1 ? '' : requestPath.slice(pathEnd)
  for (const segment of pathOnly.split('/')) {
    let decoded: string
    try {
      decoded = decodeURIComponent(segment)
    } catch {
      return { ok: false, reason: 'request path segment is not valid percent-encoding' }
    }
    if (decoded === '.' || decoded === '..') {
      return { ok: false, reason: 'request path must not contain a dot segment' }
    }
  }
  const basePath = base.pathname === '/' ? '' : base.pathname.replace(/\/$/, '')
  let resolved: URL
  try {
    resolved = new URL(`${base.origin}${basePath}${pathOnly}${query}`)
  } catch {
    return { ok: false, reason: 'request path is not a valid URL path' }
  }
  if (resolved.origin !== base.origin) {
    return { ok: false, reason: 'request path must stay on the api.baseUrl origin' }
  }
  if (!pathStaysUnder(resolved.pathname, basePath)) {
    return { ok: false, reason: 'request path leaves the api.baseUrl path' }
  }
  return { ok: true, url: resolved.toString() }
}

function pathStaysUnder(pathname: string, basePath: string): boolean {
  return basePath === '' || pathname === basePath || pathname.startsWith(`${basePath}/`)
}
