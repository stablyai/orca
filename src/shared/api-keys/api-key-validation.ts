/**
 * Checks for API key fields, shared by main (the authority) and Settings (inline hints).
 * Messages name the field, never echo a value.
 */
import { readBrowserPasswordAgentAccess } from '../browser/passwords/browser-password-agent-access'
import { normalizeVaultScope } from '../agent-secrets/vault-scope'
import type { ApiKeyAttach, ApiKeyFields } from './api-keys-types'
import { isApiKeyDailyLimit, readApiKeyMethods } from './api-key-use-limits'
import { KNOWN_SECRET_MIN_LENGTH } from '../observability/known-secret-values'

export const API_KEY_MAX_HOSTS = 16
export const API_KEY_VALUE_MAX = 8192
export const API_KEY_NOTE_MAX = 4096
const SERVICE_MAX = 80
const PREFIX_MAX = 32

const ENV_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/
const HEADER_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/
const QUERY_PARAM = /^[A-Za-z0-9_.~-]{1,64}$/
const HOST =
  /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*(:\d{1,5})?$/

/**
 * Names a key may not take as its env var: they steer how the launched program or Orca itself runs
 * (PATH, loader and Node options, Orca's own tokens), so a key there would change more than one value.
 */
const RESERVED_ENV_NAMES = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'PWD',
  'TERM',
  'LANG',
  'NODE_OPTIONS',
  'NODE_PATH',
  'ELECTRON_RUN_AS_NODE',
  'PYTHONPATH',
  'PYTHONSTARTUP',
  'BASH_ENV',
  'ENV',
  'ZDOTDIR',
  'IFS',
  'PS4'
])
const RESERVED_ENV_PREFIXES = ['ORCA_', 'DYLD_', 'LD_', 'GIT_', 'SSH_']

/** Headers main sets itself or that would change how the request is framed. */
const RESERVED_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'upgrade',
  'te',
  'trailer',
  'keep-alive',
  'proxy-authorization',
  'proxy-connection'
])

export function apiKeyEnvNameProblem(name: string): string | null {
  if (!ENV_NAME.test(name)) {
    return 'must be capital letters, digits and _ (not starting with a digit), at most 64'
  }
  if (RESERVED_ENV_NAMES.has(name) || RESERVED_ENV_PREFIXES.some((p) => name.startsWith(p))) {
    return 'is reserved for the system or Orca'
  }
  return null
}

/** `host` or `host:port`, lowercase, as `new URL('https://' + host).host` writes it. */
export function normalizeApiKeyHost(raw: string): string | null {
  const host = raw.trim().toLowerCase()
  if (!HOST.test(host)) {
    return null
  }
  try {
    const url = new URL(`https://${host}/`)
    // Default port 443 normalizes away; a port out of range or a reshaped host is refused.
    return url.host === host || `${url.host}:443` === host ? url.host : null
  } catch {
    return null
  }
}

export function isReservedApiKeyHeader(header: string): boolean {
  return RESERVED_HEADERS.has(header.toLowerCase())
}

function attachProblem(attach: ApiKeyAttach): string | null {
  if (attach.kind === 'header') {
    if (!HEADER_TOKEN.test(attach.header) || isReservedApiKeyHeader(attach.header)) {
      return 'Header name is not a header Orca can set.'
    }
    const prefix = attach.prefix ?? ''
    // Printable ASCII only: a line break would split the header.
    if (prefix.length > PREFIX_MAX || !/^[\x20-\x7e]*$/.test(prefix)) {
      return 'Header prefix must be plain text, at most 32 characters.'
    }
    return null
  }
  return QUERY_PARAM.test(attach.param) ? null : 'Query parameter name is not valid.'
}

export function apiKeyValueProblem(value: string): string | null {
  if (!value) {
    return 'Key is empty.'
  }
  if (value.length > API_KEY_VALUE_MAX) {
    return 'Key is longer than 8192 characters.'
  }
  // Why: Orca's log and bot-output scrubbing skips shorter values, so a shorter key could show.
  if (value.length < KNOWN_SECRET_MIN_LENGTH) {
    return `Key is shorter than ${KNOWN_SECRET_MIN_LENGTH} characters.`
  }
  // Printable ASCII: anything else could not travel in a header or URL unchanged.
  return /^[\x21-\x7e]+$/.test(value)
    ? null
    : 'Key has spaces, line breaks or non-ASCII characters.'
}

export type ApiKeyFieldsCheck = { ok: true; fields: ApiKeyFields } | { ok: false; message: string }

/** Trims and normalizes Settings input; the first problem found, if any. */
export function checkApiKeyFields(input: ApiKeyFields): ApiKeyFieldsCheck {
  const name = input.name.trim()
  const nameProblem = apiKeyEnvNameProblem(name)
  if (nameProblem) {
    return { ok: false, message: `Name ${nameProblem}.` }
  }
  const service = input.service.trim()
  if (!service || service.length > SERVICE_MAX) {
    return { ok: false, message: 'Service must be 1 to 80 characters.' }
  }
  if (input.allowedHosts.length === 0 || input.allowedHosts.length > API_KEY_MAX_HOSTS) {
    return { ok: false, message: 'List 1 to 16 hosts.' }
  }
  const hosts: string[] = []
  for (const raw of input.allowedHosts) {
    const host = normalizeApiKeyHost(raw)
    if (!host) {
      return {
        ok: false,
        message: 'Each host must be an exact name like api.example.com[:port].'
      }
    }
    if (!hosts.includes(host)) {
      hosts.push(host)
    }
  }
  const attach: ApiKeyAttach =
    input.attach.kind === 'header'
      ? {
          kind: 'header',
          header: input.attach.header.trim(),
          ...(input.attach.prefix ? { prefix: input.attach.prefix } : {})
        }
      : { kind: 'query', param: input.attach.param.trim() }
  const problem = attachProblem(attach)
  if (problem) {
    return { ok: false, message: problem }
  }
  const envName = input.envName?.trim() || undefined
  const envProblem = envName === undefined ? null : apiKeyEnvNameProblem(envName)
  if (envProblem) {
    return { ok: false, message: `Env var name ${envProblem}.` }
  }
  const agentAccess = readBrowserPasswordAgentAccess(input.agentAccess)
  if (!agentAccess) {
    return { ok: false, message: 'Agent access is not valid.' }
  }
  const allowedMethods = readApiKeyMethods(input.allowedMethods)
  if (!allowedMethods || allowedMethods.length === 0) {
    return { ok: false, message: 'Pick at least one HTTP method.' }
  }
  if (!isApiKeyDailyLimit(input.dailyLimit)) {
    return { ok: false, message: 'Daily limit must be a whole number from 1 to 1000000.' }
  }
  const scope = input.scope !== undefined ? normalizeVaultScope(input.scope) : undefined
  return {
    ok: true,
    fields: {
      name,
      service,
      allowedHosts: hosts,
      attach,
      envAllowed: input.envAllowed === true,
      ...(envName && envName !== name ? { envName } : {}),
      agentAccess,
      allowedMethods,
      dailyLimit: input.dailyLimit,
      ...(scope && scope.kind !== 'global' ? { scope } : {})
    }
  }
}

/** The env var a key goes in. */
export function apiKeyEnvName(entry: { name: string; envName?: string }): string {
  return entry.envName ?? entry.name
}

/** The variable holding Orca's gateway address for a key whose own variable is `envName`. */
export function apiKeyGatewayUrlEnvName(envName: string): string {
  return `${envName}_BASE_URL`
}

/**
 * Both variables an env-allowed key fills in a program's environment: its own, holding a placeholder,
 * and its gateway address. Two env-allowed keys may share neither.
 */
export function apiKeyEnvVariables(entry: { name: string; envName?: string }): [string, string] {
  const envName = apiKeyEnvName(entry)
  return [envName, apiKeyGatewayUrlEnvName(envName)]
}
