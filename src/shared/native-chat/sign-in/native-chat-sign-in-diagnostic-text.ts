import { redactString } from '../../observability/redactor'

export const SIGN_IN_DIAGNOSTIC_MAX_INPUT_BYTES = 32_768
export const SIGN_IN_DIAGNOSTIC_OVERSIZED_FALLBACK = '[redacted:oversized-diagnostic]'
export const SIGN_IN_DIAGNOSTIC_MALFORMED_FALLBACK = '[redacted:malformed-diagnostic]'

const MIN_KNOWN_IDENTIFIER_LENGTH = 4

const SENSITIVE_URL_PARAM_KEYS = new Set([
  'token',
  'access_token',
  'id_token',
  'refresh_token',
  'code',
  'api_key',
  'apikey',
  'key',
  'secret',
  'client_secret',
  'sig',
  'signature',
  'auth',
  'authorization',
  'session',
  'session_id',
  'jwt',
  'password',
  'passwd',
  'cookie',
  'credential',
  'x-amz-credential',
  'x-amz-security-token',
  'x-amz-signature'
])

const TRAILING_PUNCTUATION = new Set(['.', ',', ';', ':', '!', '?', ')', ']', '}', '"', "'", '>'])

const GOOGLE_TOKENS = [
  /\bya29\.[A-Za-z0-9._~+/-]{8,}/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\b1\/\/[0-9A-Za-z_-]{10,}/g
] as const

const SPLIT_TOKEN_PREFIX =
  /\b(ya29\.|AIza|1\/\/|sk-ant-|sk-(?:proj-)?|gh[pousr]_|github_pat_|eyJ)([A-Za-z0-9._~+/=-]{4,}(?:\r?\n[ \t]*(?![A-Za-z-]+\s*:)[A-Za-z0-9._~+/=-]+)+)/g

const INLINE_CREDENTIAL_HEADER =
  /(^|[\r\n,;{])([ \t]*["']?(?:Proxy-)?Authorization["']?|[ \t]*["']?Cookie["']?|[ \t]*["']?Set-Cookie["']?|[ \t]*["']?X-Api-Key["']?|[ \t]*["']?X-Auth-Token["']?)\s*:\s*("[^"\r\n]*"|'[^'\r\n]*'|[^\r\n}]+)/gi

const ACCOUNT_ID_PREFIX = /\b(?:acct|org)_[A-Za-z0-9_-]{4,}\b/g
const POSIX_HOME_WITH_SLASH = /(?<![A-Za-z0-9._-])\/(?:Users|home)\/[^/\r\n"'<>]+(?=\/)/g
const POSIX_HOME_BARE = /(?<![A-Za-z0-9._-])\/(?:Users|home)\/[^\s/\r\n"'<>.,;:!?)\]}]+/g
const WINDOWS_HOME_WITH_SEP = /\b[A-Za-z]:[\\/]Users[\\/][^\\/\r\n"'<>]+(?=[\\/])/g
const WINDOWS_HOME_BARE = /\b[A-Za-z]:[\\/]Users[\\/][^\s\\/\r\n"'<>.,;:!?)\]}]+/g
const ROOT_PATH =
  /(?<![A-Za-z0-9._-])\/root(?:\/[^\s"'<>]*[^\s"'<>.,;:!?)\]}]|(?=$|[\s"'<>.,;:!?)\]}]))/g
const UNC_PATH =
  /(?<![A-Za-z0-9._-])\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9.$_-]+(?:\\[^\s"'<>]*[^\s"'<>.,;:!?)\]}])?/g
const SSH_URI = /\bssh:\/\/[^\s"'<>]*[^\s"'<>.,;:!?)\]}]/gi
const SSH_SCP_TARGET =
  /(?<![A-Za-z0-9._-])([A-Za-z0-9._-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*):(\/[A-Za-z0-9._/~-]+)/g

export const SIGN_IN_MALFORMED_SECRET_HINT =
  /(?:authorization|cookie|set-cookie|bearer|ya29\.|aiza|sk-|gh[pousr]_|eyj|-----begin|access_token|refresh_token|id_token|api_key|secret|password)/i

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

function isSensitiveUrlParamKey(rawKey: string): boolean {
  let decoded = rawKey
  try {
    decoded = decodeURIComponent(rawKey.replaceAll('+', ' '))
  } catch {
    return true
  }
  const lower = decoded.trim().toLowerCase()
  if (SENSITIVE_URL_PARAM_KEYS.has(lower)) {
    return true
  }
  return (
    lower.endsWith('_token') ||
    lower.endsWith('_secret') ||
    lower.endsWith('_key') ||
    lower.includes('password') ||
    lower.includes('passwd') ||
    lower.includes('token') ||
    lower.includes('secret') ||
    lower.includes('auth')
  )
}

/** Linear-time PEM block scrubber so repeated unmatched BEGIN markers cannot trigger suffix rescans. */
function redactPemBlocksLinear(input: string): string {
  const beginMarker = '-----BEGIN '
  let idx = input.indexOf(beginMarker)
  if (idx === -1) {
    return input
  }
  const parts: string[] = []
  let cursor = 0
  while (idx !== -1) {
    const headerEnd = input.indexOf('-----', idx + beginMarker.length)
    parts.push(input.slice(cursor, idx), '[redacted:pem]')
    if (headerEnd === -1) {
      return parts.join('')
    }
    const endMarker = input.indexOf('-----END ', headerEnd + 5)
    if (endMarker === -1) {
      return parts.join('')
    }
    const endTrailer = input.indexOf('-----', endMarker + 9)
    if (endTrailer === -1) {
      return parts.join('')
    }
    cursor = endTrailer + 5
    idx = input.indexOf(beginMarker, cursor)
  }
  parts.push(input.slice(cursor))
  return parts.join('')
}

function decodeJsonEscapesLinear(input: string): { text: string; malformed: boolean } {
  if (!input.includes('\\')) {
    return { text: input, malformed: false }
  }
  let out = ''
  let malformed = false
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!
    if (ch !== '\\' || i + 1 >= input.length) {
      out += ch
      continue
    }
    const next = input[i + 1]!
    if (next === 'n') {
      out += '\n'
      i += 1
    } else if (next === 'r') {
      out += '\r'
      i += 1
    } else if (next === 't') {
      out += '\t'
      i += 1
    } else if (next === '"' || next === '/' || next === '\\') {
      out += next
      i += 1
    } else if (next === 'u') {
      const hex = input.slice(i + 2, i + 6)
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        out += String.fromCharCode(Number.parseInt(hex, 16))
        i += 5
      } else {
        malformed = true
        out += ch
      }
    } else {
      out += ch
    }
  }
  return { text: out, malformed }
}

function redactParamList(raw: string): string {
  const normalized = raw.replace(/%26/gi, '&').replace(/%3d/gi, '=')
  const pairs = normalized.split('&')
  let changed = false
  const out = pairs.map((pair) => {
    const eq = pair.indexOf('=')
    if (eq === -1) {
      return pair
    }
    const key = pair.slice(0, eq)
    if (isSensitiveUrlParamKey(key)) {
      changed = true
      return '[redacted:url-param]'
    }
    return pair
  })
  return changed ? out.join('&') : raw
}

function redactSingleUrl(rawUrl: string): string {
  let end = rawUrl.length
  while (end > 0 && TRAILING_PUNCTUATION.has(rawUrl[end - 1]!)) {
    end -= 1
  }
  const core = rawUrl.slice(0, end)
  const suffix = rawUrl.slice(end)
  const hashIdx = core.indexOf('#')
  const beforeHash = hashIdx === -1 ? core : core.slice(0, hashIdx)
  const rawHash = hashIdx === -1 ? null : core.slice(hashIdx + 1)

  const qIdx = beforeHash.indexOf('?')
  const base = qIdx === -1 ? beforeHash : beforeHash.slice(0, qIdx)
  const rawQuery = qIdx === -1 ? null : beforeHash.slice(qIdx + 1)

  const cleanBase = base.replace(/(https?:\/\/)([^/@\s]+)@/i, '$1[redacted]@')
  const cleanQuery = rawQuery === null ? null : redactParamList(rawQuery)

  let cleanHash: string | null = rawHash
  if (rawHash !== null) {
    const hashQ = rawHash.indexOf('?')
    if (hashQ !== -1) {
      cleanHash = `${rawHash.slice(0, hashQ + 1)}${redactParamList(rawHash.slice(hashQ + 1))}`
    } else if (rawHash.includes('=')) {
      cleanHash = redactParamList(rawHash)
    }
  }

  return `${cleanBase}${cleanQuery !== null ? `?${cleanQuery}` : ''}${cleanHash !== null ? `#${cleanHash}` : ''}${suffix}`
}

function redactUrlsLinear(input: string): string {
  const lower = input.toLowerCase()
  let pos = 0
  let cursor = 0
  const parts: string[] = []
  while (pos < input.length) {
    const http = lower.indexOf('http://', pos)
    const https = lower.indexOf('https://', pos)
    const start = http === -1 ? https : https === -1 ? http : Math.min(http, https)
    if (start === -1) {
      break
    }
    let end = start
    while (end < input.length && !/[\s"'<>]/.test(input[end]!)) {
      end += 1
    }
    parts.push(input.slice(cursor, start), redactSingleUrl(input.slice(start, end)))
    cursor = end
    pos = end
  }
  if (parts.length === 0) {
    return input
  }
  parts.push(input.slice(cursor))
  return parts.join('')
}

function scrubKnownIdentifiers(text: string, identifiers: readonly string[] | undefined): string {
  if (!identifiers || identifiers.length === 0) {
    return text
  }
  let out = text
  for (const raw of identifiers) {
    const needle = raw.trim()
    if (needle.length < MIN_KNOWN_IDENTIFIER_LENGTH) {
      continue
    }
    const lowerNeedle = needle.toLowerCase()
    const lowerOut = out.toLowerCase()
    let idx = lowerOut.indexOf(lowerNeedle)
    if (idx === -1) {
      continue
    }
    const parts: string[] = []
    let cursor = 0
    while (idx !== -1) {
      parts.push(out.slice(cursor, idx), '[redacted:account]')
      cursor = idx + needle.length
      idx = lowerOut.indexOf(lowerNeedle, cursor)
    }
    parts.push(out.slice(cursor))
    out = parts.join('')
  }
  return out
}

export function scrubSignInDiagnosticText(
  raw: string,
  knownIdentifiers: readonly string[] | undefined
): string {
  if (raw.length === 0) {
    return ''
  }
  if (
    raw.length > SIGN_IN_DIAGNOSTIC_MAX_INPUT_BYTES ||
    utf8ByteLength(raw) > SIGN_IN_DIAGNOSTIC_MAX_INPUT_BYTES
  ) {
    return SIGN_IN_DIAGNOSTIC_OVERSIZED_FALLBACK
  }
  // Catch raw UNC paths (`\\host\share`) before JSON escape decoding turns `\\` into `\`.
  const uncPrescrubbed = raw.replace(UNC_PATH, '[redacted:path]')
  const decoded = decodeJsonEscapesLinear(uncPrescrubbed)
  if (decoded.malformed && SIGN_IN_MALFORMED_SECRET_HINT.test(raw)) {
    return SIGN_IN_DIAGNOSTIC_MALFORMED_FALLBACK
  }
  let out = decoded.text
    .replace(
      SPLIT_TOKEN_PREFIX,
      (_match, prefix: string, rest: string) => `${prefix}${rest.replace(/\r?\n[ \t]*/g, '')}`
    )
    .replace(/\r?\n[ \t]+/g, ' ')
    .replace(
      INLINE_CREDENTIAL_HEADER,
      (_match, sep: string, header: string) => `${sep}${header}: [redacted:header]`
    )

  // Parse URL query/fragment secrets BEFORE generic key=value redaction so harmless sibling params stay readable.
  out = redactUrlsLinear(out)
  out = redactString(redactPemBlocksLinear(out))
  for (const pattern of GOOGLE_TOKENS) {
    out = out.replace(pattern, '[redacted:google-token]')
  }
  out = out.replace(
    INLINE_CREDENTIAL_HEADER,
    (_match, sep: string, header: string) => `${sep}${header}: [redacted:header]`
  )
  out = out
    .replace(SSH_URI, '[redacted:ssh]')
    .replace(SSH_SCP_TARGET, '[redacted:ssh]')
    .replace(UNC_PATH, '[redacted:path]')
    .replace(WINDOWS_HOME_WITH_SEP, '~')
    .replace(WINDOWS_HOME_BARE, '~')
    .replace(POSIX_HOME_WITH_SLASH, '~')
    .replace(POSIX_HOME_BARE, '~')
    .replace(ROOT_PATH, '[redacted:path]')
    .replace(ACCOUNT_ID_PREFIX, '[redacted:account]')

  return scrubKnownIdentifiers(out, knownIdentifiers)
}
