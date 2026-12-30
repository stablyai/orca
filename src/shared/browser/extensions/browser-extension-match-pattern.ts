// The host may name a port (or :* for any); without one it matches every port, as in Chrome.
const MATCH_PATTERN =
  /^(\*|https?|wss?|file|ftp):\/\/(\*|\*\.[^/*:]+|\[[^\]/]*\]|[^/*:]+)?(?::(\d+|\*))?(\/.*)$/
const DEFAULT_PORTS: Record<string, string> = {
  http: '80',
  https: '443',
  ws: '80',
  wss: '443',
  ftp: '21'
}

type ExtensionMatchPatternParts = { scheme: string; host: string; port: string; path: string }

/** Splits a Chrome match pattern; a missing port means any port (`*`). Null when Chrome rejects it. */
export function parseExtensionMatchPattern(pattern: string): ExtensionMatchPatternParts | null {
  const match = MATCH_PATTERN.exec(pattern)
  if (!match) {
    return null
  }
  const [, scheme, host = '', port = '*', path] = match
  // Chrome requires a host for every scheme except file://, and rejects numeric ports on * or file://.
  if (
    (scheme !== 'file' && host === '') ||
    ((scheme === '*' || scheme === 'file') && port !== '*') ||
    (port !== '*' && Number(port) > 65535)
  ) {
    return null
  }
  return { scheme, host, port, path }
}

function globToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*')
  return new RegExp(`^${escaped}$`)
}

/** Chrome match-pattern test (https://developer.chrome.com/docs/extensions/develop/concepts/match-patterns). */
export function matchesExtensionMatchPattern(pattern: string, rawUrl: string): boolean {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return false
  }
  const scheme = url.protocol.slice(0, -1)
  // Orca loads all extensions with allowFileAccess: false, so file:// URLs never match.
  if (scheme === 'file') {
    return false
  }
  if (pattern === '<all_urls>') {
    return ['http', 'https', 'ws', 'wss', 'ftp'].includes(scheme)
  }
  const parsed = parseExtensionMatchPattern(pattern)
  if (!parsed) {
    return false
  }
  const { scheme: patternScheme, host: patternHost, port: patternPort, path: patternPath } = parsed
  const schemeMatches =
    patternScheme === '*'
      ? ['http', 'https', 'ws', 'wss'].includes(scheme)
      : patternScheme === scheme
  if (!schemeMatches) {
    return false
  }
  const host = url.hostname.toLowerCase()
  const wantedHost = patternHost.toLowerCase()
  const hostMatches =
    wantedHost === '*' ||
    (wantedHost.startsWith('*.')
      ? host === wantedHost.slice(2) || host.endsWith(wantedHost.slice(1))
      : host === wantedHost)
  const portMatches = patternPort === '*' || patternPort === (url.port || DEFAULT_PORTS[scheme])
  const path = `${url.pathname}${url.search}`
  return (
    hostMatches &&
    portMatches &&
    (patternPath === `${path}/*` || globToRegExp(patternPath).test(path))
  )
}
