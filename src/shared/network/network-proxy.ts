export type NetworkProxySettings = {
  httpProxyUrl?: string | null
  httpProxyBypassRules?: string | null
}

// One English table: `message` stays English; the settings UI translates by code.
export const PROXY_URL_FAILURE_COPY = {
  tooLong: 'Proxy URL is too long.',
  invalid: 'Enter a valid proxy URL.',
  unsupportedProtocol: 'Use an http, https, socks, socks4, or socks5 proxy URL.',
  unsupportedHeadlessProtocol: 'Use an http or https proxy URL on SSH hosts.',
  missingHost: 'Proxy URL must include a host.'
} as const

export type ProxyUrlFailureCode = keyof typeof PROXY_URL_FAILURE_COPY

export type ProxyUrlValidationResult =
  | { ok: true; value: string; message?: undefined }
  | { ok: false; value: ''; message: string; code: ProxyUrlFailureCode }

function proxyUrlFailure(code: ProxyUrlFailureCode): ProxyUrlValidationResult {
  return { ok: false, value: '', message: PROXY_URL_FAILURE_COPY[code], code }
}

const PROXY_URL_MAX_LENGTH = 2048
const PROXY_BYPASS_RULES_MAX_LENGTH = 4096
const PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks:', 'socks4:', 'socks5:'])
const HEADLESS_PROXY_PROTOCOLS = new Set(['http:', 'https:'])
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
export const SYSTEM_PROXY_LOOPBACK_BYPASS = ['localhost', '127.0.0.1', '::1'] as const

function formatProxyUrl(url: URL): string {
  const auth =
    url.username || url.password ? `${url.username}${url.password ? `:${url.password}` : ''}@` : ''
  return `${url.protocol}//${auth}${url.host}`
}

export function normalizeProxyUrl(
  value: unknown,
  options?: { headless?: boolean }
): ProxyUrlValidationResult {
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
  if (options?.headless && !HEADLESS_PROXY_PROTOCOLS.has(parsed.protocol)) {
    return proxyUrlFailure('unsupportedHeadlessProtocol')
  }
  if (!parsed.hostname) {
    return proxyUrlFailure('missingHost')
  }
  return { ok: true, value: formatProxyUrl(parsed) }
}

/** Normalizing drops a default port, and curl and Git read an http proxy without one as port 1080. */
export function withExplicitProxyPort(proxyUrl: string): string {
  if (!/^https?:/.test(proxyUrl) || /:\d+$/.test(proxyUrl)) {
    return proxyUrl
  }
  const withPort = `${proxyUrl}:${proxyUrl.startsWith('https:') ? 443 : 80}`
  // Some callers validate the result again, which would drop a URL over the limit.
  return withPort.length > PROXY_URL_MAX_LENGTH ? proxyUrl : withPort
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
  const proxyUrl = withExplicitProxyPort(proxy.value)
  const env: Record<string, string> = {
    HTTP_PROXY: proxyUrl,
    HTTPS_PROXY: proxyUrl,
    ALL_PROXY: proxyUrl,
    http_proxy: proxyUrl,
    https_proxy: proxyUrl,
    all_proxy: proxyUrl
  }
  const bypassRules = normalizeProxyBypassRules(settings?.httpProxyBypassRules)
  // Explicit proxy settings must not inherit shell NO_PROXY; only the configured bypass field controls child-process exclusions.
  const noProxy = bypassRules ? bypassRules.replaceAll(';', ',') : ''
  env.NO_PROXY = noProxy
  env.no_proxy = noProxy
  return env
}

/** Write both spellings so a daemon or shell cannot restore a shadowed alias. */
export function buildLaunchProxyEnv(
  settings: NetworkProxySettings | null | undefined,
  explicit: Readonly<Record<string, string>> | undefined,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  const proxy = buildConfiguredProxyEnv(settings)
  if (!explicit) {
    return proxy
  }
  for (const [name, value] of Object.entries(explicit)) {
    const upper = name.toUpperCase()
    if (!PROXY_ENVIRONMENT_KEYS.includes(upper)) {
      continue
    }
    const lower = upper.toLowerCase()
    if (platform !== 'win32' && name !== upper && name !== lower) {
      continue
    }
    proxy[upper] = explicit[upper] ?? value
    proxy[lower] = explicit[lower] ?? value
  }
  return proxy
}
