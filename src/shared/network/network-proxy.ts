export type NetworkProxySettings = {
  httpProxyUrl?: string | null
  httpProxyBypassRules?: string | null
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

function proxyUrlFailure(code: ProxyUrlFailureCode): ProxyUrlValidationResult {
  return { ok: false, value: '', message: PROXY_URL_FAILURE_COPY[code], code }
}

const PROXY_URL_MAX_LENGTH = 2048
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
export const NO_PROXY_ENV_KEYS = ['NO_PROXY', 'no_proxy'] as const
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

/** NO_PROXY entries without the Settings field's length cap, for inherited environment lists. */
export function inheritedNoProxyEntries(value: string | undefined): string[] {
  return (value ?? '')
    .split(/[;,\s]/)
    .map((rule) => rule.trim())
    .filter(Boolean)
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
/** Loopback stays direct even though Chromium never lists its implicit bypass in Settings. */
export const LOOPBACK_NO_PROXY_ENTRIES = [
  'localhost',
  '127.0.0.1',
  '127.0.0.0/8',
  '::1',
  '::ffff:127.0.0.0/104'
] as const

/** A bypass rule NO_PROXY cannot express exactly: an empty per-URL proxy applies it to Git instead. */
export type ChromiumBypassExactTarget = {
  scheme: string | null
  host: string
  port: string | null
}

type ParsedChromiumBypassRule =
  | { kind: 'no-proxy'; entry: string }
  | { kind: 'exact'; target: ChromiumBypassExactTarget }

/** Git config keys and NO_PROXY entries accept a plain hostname or a bracketed IPv6 literal. */
function isValidBypassHost(host: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(host) || /^\[[0-9A-Fa-f:.]+\]$/.test(host)
}

/** `*`, CIDR, IP and domain patterns are safe NO_PROXY entries; bare hosts widen to subdomains there. */
function parseChromiumBypassRules(rules: string | null | undefined): ParsedChromiumBypassRule[] {
  const parsed: ParsedChromiumBypassRule[] = []
  for (const rule of normalizeProxyBypassRules(rules).split(';')) {
    // `<local>` and `<-loopback>` have no NO_PROXY equivalent; loopback is always added separately.
    if (!rule || rule.startsWith('<')) {
      continue
    }
    if (rule === '*') {
      parsed.push({ kind: 'no-proxy', entry: '*' })
      continue
    }
    const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(rule)?.[1]?.toLowerCase() ?? null
    const withoutScheme = scheme ? rule.slice(scheme.length + 3) : rule
    if (/^\[?[0-9a-f:.]+\]?\/\d{1,3}$/i.test(withoutScheme)) {
      if (!scheme) {
        parsed.push({ kind: 'no-proxy', entry: withoutScheme.replace(/^\[([^\]]+)\]/, '$1') })
      }
      continue
    }
    const bracketed = /^(\[[^\]]+\])(?::(\d+))?$/.exec(withoutScheme)
    const hostPort = bracketed ? null : /^([^:]+):(\d+)$/.exec(withoutScheme)
    const host = bracketed?.[1] ?? hostPort?.[1] ?? withoutScheme
    const port = bracketed?.[2] ?? hostPort?.[2] ?? null
    if (!host) {
      continue
    }
    if (bracketed || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
      if (!isValidBypassHost(host)) {
        continue
      }
      if (scheme || port) {
        parsed.push({ kind: 'exact', target: { scheme, host, port } })
      } else {
        parsed.push({ kind: 'no-proxy', entry: bracketed ? host.slice(1, -1) : host })
      }
      continue
    }
    if (host.startsWith('*.')) {
      if (!scheme && port === null && isValidBypassHost(host.slice(2))) {
        parsed.push({ kind: 'no-proxy', entry: host.slice(1) })
      }
      continue
    }
    if (host.includes('*') || host.includes(':')) {
      continue
    }
    if (host.startsWith('.')) {
      if (!scheme && port === null && isValidBypassHost(host)) {
        parsed.push({ kind: 'no-proxy', entry: host })
      }
      continue
    }
    if (!isValidBypassHost(host)) {
      continue
    }
    if (scheme || port) {
      parsed.push({ kind: 'exact', target: { scheme, host, port } })
    } else {
      parsed.push({ kind: 'no-proxy', entry: host })
    }
  }
  return parsed
}

/** Chromium rules as `NO_PROXY` entries; exact hosts and ports are left to target-aware callers. */
export function chromiumBypassRulesToNoProxyEntries(rules: string | null | undefined): string[] {
  return parseChromiumBypassRules(rules).flatMap((rule) =>
    rule.kind === 'no-proxy' ? [rule.entry] : []
  )
}

/** Chromium rules that need exact host (and optional scheme/port) matching. */
export function chromiumBypassRulesToExactTargets(
  rules: string | null | undefined
): ChromiumBypassExactTarget[] {
  return parseChromiumBypassRules(rules).flatMap((rule) =>
    rule.kind === 'exact' ? [rule.target] : []
  )
}
