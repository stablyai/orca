export type NetworkProxySettings = {
  httpProxyUrl?: string | null
  httpProxyBypassRules?: string | null
  /** Absolute path to a PEM CA bundle for a TLS-intercepting proxy. */
  httpProxyCaPath?: string | null
}

// One English table: `message` stays English; the settings UI translates by code.
export const PROXY_URL_FAILURE_COPY = {
  tooLong: 'Proxy URL is too long.',
  invalid: 'Enter a valid proxy URL.',
  unsupportedProtocol: 'Use an http, https, socks, socks4, or socks5 proxy URL.',
  missingHost: 'Proxy URL must include a host.'
} as const

export type ProxyUrlFailureCode = keyof typeof PROXY_URL_FAILURE_COPY

export type ProxyUrlValidationResult =
  | { ok: true; value: string; message?: undefined }
  | { ok: false; value: ''; message: string; code: ProxyUrlFailureCode }

export const PROXY_CA_PATH_FAILURE_COPY = {
  tooLong: 'Proxy CA path is too long.',
  notAbsolute: 'Enter an absolute path to a PEM file.',
  invalidCharacters: 'Proxy CA path contains invalid characters.'
} as const

export type ProxyCaPathFailureCode = keyof typeof PROXY_CA_PATH_FAILURE_COPY

export type ProxyCaPathValidationResult =
  | { ok: true; value: string; message?: undefined }
  | { ok: false; value: ''; message: string; code: ProxyCaPathFailureCode }

function proxyUrlFailure(code: ProxyUrlFailureCode): ProxyUrlValidationResult {
  return { ok: false, value: '', message: PROXY_URL_FAILURE_COPY[code], code }
}

function proxyCaPathFailure(code: ProxyCaPathFailureCode): ProxyCaPathValidationResult {
  return { ok: false, value: '', message: PROXY_CA_PATH_FAILURE_COPY[code], code }
}

const PROXY_URL_MAX_LENGTH = 2048
const PROXY_CA_PATH_MAX_LENGTH = 4096
const PROXY_BYPASS_RULES_MAX_LENGTH = 4096
const PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks:', 'socks4:', 'socks5:'])
const URL_SCHEME_RE = /^([a-z][a-z0-9+.-]*):(\/?)/i
export const PROXY_ENV_KEYS = [
  'HTTPS_PROXY',
  'https_proxy',
  'ALL_PROXY',
  'all_proxy',
  'HTTP_PROXY',
  'http_proxy'
] as const
const NO_PROXY_ENV_KEYS = ['NO_PROXY', 'no_proxy'] as const
/** Every variable the environment proxy readers below consult. */
export const PROXY_ENVIRONMENT_KEYS: readonly string[] = [...PROXY_ENV_KEYS, ...NO_PROXY_ENV_KEYS]

function formatProxyUrl(url: URL): string {
  const auth =
    url.username || url.password ? `${url.username}${url.password ? `:${url.password}` : ''}@` : ''
  return `${url.protocol}//${auth}${url.host}`
}

export function normalizeProxyUrl(value: unknown): ProxyUrlValidationResult {
  if (typeof value !== 'string') {
    return { ok: true, value: '' }
  }
  const trimmed = value.trim()
  if (!trimmed) {
    return { ok: true, value: '' }
  }
  if (trimmed.length > PROXY_URL_MAX_LENGTH) {
    return proxyUrlFailure('tooLong')
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return proxyUrlFailure('invalid')
  }
  if (!PROXY_PROTOCOLS.has(parsed.protocol)) {
    return proxyUrlFailure('unsupportedProtocol')
  }
  if (!parsed.hostname) {
    return proxyUrlFailure('missingHost')
  }
  return { ok: true, value: formatProxyUrl(parsed) }
}

function splitBypassRules(value: unknown, separators: RegExp): string {
  if (typeof value !== 'string') {
    return ''
  }
  return value
    .slice(0, PROXY_BYPASS_RULES_MAX_LENGTH)
    .split(separators)
    .map((rule) => rule.trim())
    .filter(Boolean)
    .join(';')
}

export function normalizeProxyBypassRules(value: unknown): string {
  return splitBypassRules(value, /[;,\n]/)
}

// Why: undici's EnvHttpProxyAgent and Claude Code split NO_PROXY on blanks as well as commas.
export function normalizeNoProxyRules(value: string | undefined): string {
  return splitBypassRules(value, /[;,\s]/)
}

/** Validates an optional absolute PEM bundle path; existence is checked where the file is read. */
export function normalizeProxyCaPath(value: unknown): ProxyCaPathValidationResult {
  if (typeof value !== 'string') {
    return { ok: true, value: '' }
  }
  const trimmed = value.trim()
  if (!trimmed) {
    return { ok: true, value: '' }
  }
  if (trimmed.length > PROXY_CA_PATH_MAX_LENGTH) {
    return proxyCaPathFailure('tooLong')
  }
  if (/[\0\r\n]/.test(trimmed)) {
    return proxyCaPathFailure('invalidCharacters')
  }
  // Renderer has no node:path; check POSIX, Windows drive, and UNC absolute prefixes directly.
  const isPosixAbsolute = trimmed.startsWith('/')
  const isWindowsDriveAbsolute = /^[A-Za-z]:[\\/]/.test(trimmed)
  const isWindowsUncAbsolute = /^\\\\[^\\/\s]+\\[^\\/\s]+/.test(trimmed)
  if (!isPosixAbsolute && !isWindowsDriveAbsolute && !isWindowsUncAbsolute) {
    return proxyCaPathFailure('notAbsolute')
  }
  return { ok: true, value: trimmed }
}

// curl and Chromium treat a scheme-less proxy env value (`host:port`) as an HTTP proxy.
// `host:port` also fits the scheme grammar, so a value only carries a scheme when a `/`
// follows the colon or the scheme is a supported proxy protocol (`http:/proxy:3128`).
export function withDefaultHttpProxyScheme(rawProxy: string): string {
  const scheme = URL_SCHEME_RE.exec(rawProxy)
  const hasScheme =
    scheme !== null && (scheme[2] === '/' || PROXY_PROTOCOLS.has(`${scheme[1].toLowerCase()}:`))
  return hasScheme ? rawProxy : `http://${rawProxy}`
}

export function firstNonEmptyEnv(
  env: Record<string, string | undefined>,
  keys: readonly string[]
): string | null {
  for (const key of keys) {
    const value = env[key]?.trim()
    if (value) {
      return value
    }
  }
  return null
}

export function getProxyUrlFromEnvironment(
  env: Record<string, string | undefined>
): ProxyUrlValidationResult {
  const rawProxy = firstNonEmptyEnv(env, PROXY_ENV_KEYS)
  return rawProxy
    ? normalizeProxyUrl(withDefaultHttpProxyScheme(rawProxy))
    : { ok: true, value: '' }
}

export function getProxyBypassRulesFromEnvironment(
  env: Record<string, string | undefined>
): string {
  for (const key of NO_PROXY_ENV_KEYS) {
    const rules = normalizeNoProxyRules(env[key])
    if (rules) {
      return rules
    }
  }
  return ''
}

export function buildConfiguredProxyEnv(
  settings: NetworkProxySettings | null | undefined
): Record<string, string> {
  const proxy = normalizeProxyUrl(settings?.httpProxyUrl)
  if (!proxy.ok || !proxy.value) {
    return {}
  }
  const env: Record<string, string> = {
    HTTP_PROXY: proxy.value,
    HTTPS_PROXY: proxy.value,
    ALL_PROXY: proxy.value,
    http_proxy: proxy.value,
    https_proxy: proxy.value,
    all_proxy: proxy.value
  }
  const bypassRules = normalizeProxyBypassRules(settings?.httpProxyBypassRules)
  // Explicit proxy settings must not inherit shell NO_PROXY; only the configured bypass field controls child-process exclusions.
  const noProxy = bypassRules ? bypassRules.replaceAll(';', ',') : ''
  env.NO_PROXY = noProxy
  env.no_proxy = noProxy
  // Export the proxy CA only alongside an active configured proxy so direct sessions never inherit extra trust.
  const caPath = normalizeProxyCaPath(settings?.httpProxyCaPath)
  if (caPath.ok && caPath.value) {
    env.NODE_EXTRA_CA_CERTS = caPath.value
  }
  return env
}

export function redactProxyUrl(value: string): string {
  const parsed = normalizeProxyUrl(value)
  if (!parsed.ok || !parsed.value) {
    return parsed.value
  }
  const url = new URL(parsed.value)
  if (url.username || url.password) {
    url.username = '***'
    url.password = url.password ? '***' : ''
  }
  return formatProxyUrl(url)
}
