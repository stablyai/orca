import {
  SIGN_IN_DIAGNOSTIC_MALFORMED_FALLBACK,
  SIGN_IN_DIAGNOSTIC_MAX_INPUT_BYTES,
  SIGN_IN_DIAGNOSTIC_OVERSIZED_FALLBACK,
  SIGN_IN_MALFORMED_SECRET_HINT,
  scrubSignInDiagnosticText,
  utf8ByteLength
} from './native-chat-sign-in-diagnostic-text'

const MAX_DEPTH = 6
const MAX_NODES = 64
const MAX_OUTPUT_CHARS = 4_000
const TRUNCATED_SUFFIX = '\n…[truncated]'

const SENSITIVE_OBJECT_KEYS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
  'token',
  'access_token',
  'accesstoken',
  'id_token',
  'idtoken',
  'refresh_token',
  'refreshtoken',
  'secret',
  'client_secret',
  'clientsecret',
  'password',
  'passwd',
  'api_key',
  'apikey',
  'bearer',
  'env',
  'environment',
  'env_vars',
  'credential',
  'credentials',
  'private_key',
  'privatekey'
])

function isSensitiveObjectKey(key: string): boolean {
  const lower = key.toLowerCase()
  const compact = lower.replace(/[^a-z0-9]+/g, '')
  if (SENSITIVE_OBJECT_KEYS.has(lower) || SENSITIVE_OBJECT_KEYS.has(compact)) {
    return true
  }
  return /(apikey|token|secret|password|passwd|authorization|bearer|cookie|privkey|privatekey)/.test(
    compact
  )
}

type WalkBudget = {
  nodes: number
  overflowed: boolean
  seen: WeakSet<object>
}

function safeReadOwnProp(
  target: unknown,
  key: string
): { ok: true; value: unknown } | { ok: false } {
  try {
    const desc = Object.getOwnPropertyDescriptor(target, key)
    if (!desc) {
      return { ok: true, value: undefined }
    }
    if ('get' in desc && typeof desc.get === 'function') {
      return { ok: true, value: desc.get.call(target) }
    }
    return { ok: true, value: desc.value }
  } catch {
    return { ok: false }
  }
}

function safeReadValue(read: () => unknown): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: read() }
  } catch {
    return { ok: false }
  }
}

function normalizeStructuredValue(
  value: unknown,
  depth: number,
  budget: WalkBudget,
  knownIdentifiers: readonly string[] | undefined
): unknown {
  if (budget.overflowed) {
    return SIGN_IN_DIAGNOSTIC_OVERSIZED_FALLBACK
  }
  if (value === null || value === undefined) {
    return value
  }
  if (typeof value === 'string') {
    if (
      value.length > SIGN_IN_DIAGNOSTIC_MAX_INPUT_BYTES ||
      utf8ByteLength(value) > SIGN_IN_DIAGNOSTIC_MAX_INPUT_BYTES
    ) {
      budget.overflowed = true
      return SIGN_IN_DIAGNOSTIC_OVERSIZED_FALLBACK
    }
    const trimmed = value.trim()
    if (depth < MAX_DEPTH && (trimmed.startsWith('{') || trimmed.startsWith('['))) {
      try {
        const parsed: unknown = JSON.parse(trimmed)
        if (typeof parsed === 'object' && parsed !== null) {
          return normalizeStructuredValue(parsed, depth + 1, budget, knownIdentifiers)
        }
      } catch {
        if (SIGN_IN_MALFORMED_SECRET_HINT.test(trimmed)) {
          return SIGN_IN_DIAGNOSTIC_MALFORMED_FALLBACK
        }
      }
    }
    return scrubSignInDiagnosticText(value, knownIdentifiers)
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return value
  }
  if (typeof value !== 'object') {
    return `[unsupported:${typeof value}]`
  }
  if (depth >= MAX_DEPTH || budget.nodes >= MAX_NODES) {
    budget.overflowed = true
    return SIGN_IN_DIAGNOSTIC_OVERSIZED_FALLBACK
  }
  if (budget.seen.has(value)) {
    return '[Circular]'
  }
  budget.seen.add(value)
  budget.nodes += 1

  if (value instanceof Error) {
    const out: Record<string, unknown> = {}
    const standardFields: readonly [string, () => unknown][] = [
      ['name', () => value.name],
      ['message', () => value.message],
      ['stack', () => value.stack],
      ['cause', () => value.cause]
    ]
    for (const [key, getter] of standardFields) {
      const read = safeReadValue(getter)
      if (!read.ok) {
        out[key] = '[redacted:unreadable]'
      } else if (read.value !== undefined) {
        out[key] = normalizeStructuredValue(read.value, depth + 1, budget, knownIdentifiers)
      }
    }
    let ownKeys: string[]
    try {
      ownKeys = Object.keys(value)
    } catch {
      return out
    }
    for (const key of ownKeys) {
      if (key in out) {
        continue
      }
      if (isSensitiveObjectKey(key)) {
        out[key] = '[redacted:field]'
        continue
      }
      const read = safeReadOwnProp(value, key)
      out[key] = read.ok
        ? normalizeStructuredValue(read.value, depth + 1, budget, knownIdentifiers)
        : '[redacted:unreadable]'
    }
    return out
  }

  if (Array.isArray(value)) {
    const out: unknown[] = []
    for (let i = 0; i < value.length; i += 1) {
      if (budget.nodes >= MAX_NODES || budget.overflowed) {
        budget.overflowed = true
        break
      }
      const read = safeReadValue(() => value[i])
      out.push(
        read.ok
          ? normalizeStructuredValue(read.value, depth + 1, budget, knownIdentifiers)
          : '[redacted:unreadable]'
      )
    }
    return out
  }

  let keys: string[]
  try {
    keys = Object.keys(value)
  } catch {
    return SIGN_IN_DIAGNOSTIC_MALFORMED_FALLBACK
  }
  const out: Record<string, unknown> = {}
  for (const key of keys) {
    if (budget.nodes >= MAX_NODES || budget.overflowed) {
      budget.overflowed = true
      break
    }
    if (isSensitiveObjectKey(key)) {
      out[key] = '[redacted:field]'
      continue
    }
    const read = safeReadOwnProp(value, key)
    out[key] = read.ok
      ? normalizeStructuredValue(read.value, depth + 1, budget, knownIdentifiers)
      : '[redacted:unreadable]'
  }
  return out
}

function capOutput(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) {
    return text
  }
  return `${text.slice(0, MAX_OUTPUT_CHARS - TRUNCATED_SUFFIX.length)}${TRUNCATED_SUFFIX}`
}

/**
 * Produces one bounded, redacted diagnostic string for BOTH Show details and Copy error.
 * Enforces byte/depth/node limits before allocation, parses structured secrets before flattening,
 * sanitizes before truncating to 4000 chars, and fails closed on overflow or malformed secrets.
 */
export function sanitizeSignInDiagnostic(
  input: unknown,
  options?: { knownIdentifiers?: readonly string[] }
): string {
  if (input === null || input === undefined) {
    return ''
  }
  const knownIdentifiers = options?.knownIdentifiers
  if (typeof input === 'string') {
    const trimmed = input.trim()
    if (trimmed.length === 0) {
      return ''
    }
    if (
      trimmed.length > SIGN_IN_DIAGNOSTIC_MAX_INPUT_BYTES ||
      utf8ByteLength(trimmed) > SIGN_IN_DIAGNOSTIC_MAX_INPUT_BYTES
    ) {
      return SIGN_IN_DIAGNOSTIC_OVERSIZED_FALLBACK
    }
    const budget: WalkBudget = { nodes: 0, overflowed: false, seen: new WeakSet() }
    const normalized = normalizeStructuredValue(trimmed, 0, budget, knownIdentifiers)
    if (budget.overflowed) {
      return SIGN_IN_DIAGNOSTIC_OVERSIZED_FALLBACK
    }
    const flattened =
      typeof normalized === 'string' ? normalized : JSON.stringify(normalized, null, 2)
    return capOutput(flattened)
  }

  const budget: WalkBudget = { nodes: 0, overflowed: false, seen: new WeakSet() }
  const normalized = normalizeStructuredValue(input, 0, budget, knownIdentifiers)
  if (budget.overflowed) {
    return SIGN_IN_DIAGNOSTIC_OVERSIZED_FALLBACK
  }
  const flattened =
    typeof normalized === 'string' ? normalized : JSON.stringify(normalized, null, 2)
  return capOutput(flattened)
}
