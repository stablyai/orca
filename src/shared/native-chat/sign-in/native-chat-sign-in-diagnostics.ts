import {
  SIGN_IN_DIAGNOSTIC_HIDDEN,
  SIGN_IN_DIAGNOSTIC_MAX_INPUT_BYTES,
  SIGN_IN_MALFORMED_SECRET_HINT,
  scrubSignInDiagnosticText,
  utf8ByteLength
} from './native-chat-sign-in-diagnostic-text'

export const SIGN_IN_DIAGNOSTIC_MAX_OUTPUT_CHARS = 4_000

const MAX_DEPTH = 6
const MAX_NODES = 64
const MAX_ENUM_ITERATIONS = MAX_NODES * 2

const SENSITIVE_OBJECT_KEYS = new Set(
  'authorization proxyauthorization cookie setcookie xapikey xauthtoken xamzsecuritytoken apikey token accesstoken idtoken refreshtoken secret clientsecret password passwd privatekey sessionid credential credentials'.split(
    ' '
  )
)

function isSensitiveObjectKey(key: string): boolean {
  const compact = key.toLowerCase().replace(/[^a-z0-9]/g, '')
  if (SENSITIVE_OBJECT_KEYS.has(compact)) {
    return true
  }
  return /(apikey|token|secret|password|passwd|authorization|bearer|cookie|privkey|privatekey)/.test(
    compact
  )
}

type WalkBudget = {
  nodes: number
  bytes: number
  overflowed: boolean
  seen: WeakSet<object>
}

function consumeNode(budget: WalkBudget): boolean {
  budget.nodes += 1
  if (budget.nodes > MAX_NODES) {
    budget.overflowed = true
    return false
  }
  return true
}

function consumeBytes(budget: WalkBudget, byteCount: number): boolean {
  budget.bytes += byteCount
  if (budget.bytes > SIGN_IN_DIAGNOSTIC_MAX_INPUT_BYTES) {
    budget.overflowed = true
    return false
  }
  return true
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

function defineOwnOutputProp(out: Record<string, unknown>, key: string, value: unknown): void {
  // Use defineProperty so own keys named `__proto__`, `toString`, or `constructor` are stored safely
  // without invoking Object.prototype setters or colliding with inherited properties (C3-F2).
  Object.defineProperty(out, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true
  })
}

function walkBoundedOwnEntries(
  target: unknown,
  out: Record<string, unknown>,
  depth: number,
  budget: WalkBudget,
  knownIdentifiers: readonly string[] | undefined,
  skipExisting: boolean
): boolean {
  if (typeof target !== 'object' || target === null) {
    return false
  }
  try {
    // Bounded for...in avoids upfront Object.keys() allocation AND caps inherited prototype iterations (C3-F2).
    let iterations = 0
    for (const key in target) {
      iterations += 1
      if (iterations > MAX_ENUM_ITERATIONS) {
        budget.overflowed = true
        return false
      }
      if (!Object.hasOwn(target, key)) {
        continue
      }
      if (skipExisting && Object.hasOwn(out, key)) {
        continue
      }
      // Pre-check key.length before TextEncoder runs so huge keys fail closed without allocating UTF-8 buffers.
      if (
        key.length > SIGN_IN_DIAGNOSTIC_MAX_INPUT_BYTES ||
        !consumeNode(budget) ||
        !consumeBytes(budget, utf8ByteLength(key))
      ) {
        budget.overflowed = true
        return false
      }
      if (isSensitiveObjectKey(key)) {
        defineOwnOutputProp(out, key, SIGN_IN_DIAGNOSTIC_HIDDEN)
        continue
      }
      const read = safeReadOwnProp(target, key)
      defineOwnOutputProp(
        out,
        key,
        read.ok
          ? normalizeStructuredValue(read.value, depth + 1, budget, knownIdentifiers)
          : SIGN_IN_DIAGNOSTIC_HIDDEN
      )
      if (budget.overflowed) {
        return false
      }
    }
    return !budget.overflowed
  } catch {
    budget.overflowed = true
    return false
  }
}

function normalizeStructuredValue(
  value: unknown,
  depth: number,
  budget: WalkBudget,
  knownIdentifiers: readonly string[] | undefined
): unknown {
  if (budget.overflowed || !consumeNode(budget)) {
    return SIGN_IN_DIAGNOSTIC_HIDDEN
  }
  if (value === null || value === undefined) {
    return value
  }
  if (typeof value === 'string') {
    if (value.length > SIGN_IN_DIAGNOSTIC_MAX_INPUT_BYTES) {
      budget.overflowed = true
      return SIGN_IN_DIAGNOSTIC_HIDDEN
    }
    const byteLen = utf8ByteLength(value)
    if (!consumeBytes(budget, byteLen)) {
      return SIGN_IN_DIAGNOSTIC_HIDDEN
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
          return SIGN_IN_DIAGNOSTIC_HIDDEN
        }
      }
    }
    return scrubSignInDiagnosticText(value, knownIdentifiers)
  }
  if (typeof value === 'bigint') {
    const text = value.toString()
    return consumeBytes(budget, text.length) ? text : SIGN_IN_DIAGNOSTIC_HIDDEN
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value
  }
  if (typeof value !== 'object') {
    return `[unsupported:${typeof value}]`
  }
  if (depth >= MAX_DEPTH) {
    budget.overflowed = true
    return SIGN_IN_DIAGNOSTIC_HIDDEN
  }
  if (budget.seen.has(value)) {
    return '[Circular]'
  }
  budget.seen.add(value)

  // Classify and walk Error/Array/object inside a single try/catch with ZERO duplicate instanceof
  // or Array.isArray checks so stateful/revoked Proxies never escape unguarded (C3-F2).
  try {
    if (value instanceof Error) {
      const out: Record<string, unknown> = {}
      const standardFields: readonly [string, () => unknown][] = [
        ['name', () => value.name],
        ['message', () => value.message],
        ['stack', () => value.stack],
        ['cause', () => value.cause]
      ]
      for (const [key, getter] of standardFields) {
        if (budget.overflowed) {
          return SIGN_IN_DIAGNOSTIC_HIDDEN
        }
        const read = safeReadValue(getter)
        if (!read.ok) {
          if (!consumeNode(budget)) {
            return SIGN_IN_DIAGNOSTIC_HIDDEN
          }
          defineOwnOutputProp(out, key, SIGN_IN_DIAGNOSTIC_HIDDEN)
        } else if (read.value !== undefined) {
          if (!consumeNode(budget) || !consumeBytes(budget, utf8ByteLength(key))) {
            return SIGN_IN_DIAGNOSTIC_HIDDEN
          }
          defineOwnOutputProp(
            out,
            key,
            normalizeStructuredValue(read.value, depth + 1, budget, knownIdentifiers)
          )
        }
      }
      return walkBoundedOwnEntries(value, out, depth, budget, knownIdentifiers, true)
        ? out
        : SIGN_IN_DIAGNOSTIC_HIDDEN
    }

    if (Array.isArray(value)) {
      if (value.length > MAX_NODES - budget.nodes) {
        budget.overflowed = true
        return SIGN_IN_DIAGNOSTIC_HIDDEN
      }
      const out: unknown[] = []
      for (let i = 0; i < value.length; i += 1) {
        if (budget.overflowed) {
          return SIGN_IN_DIAGNOSTIC_HIDDEN
        }
        const read = safeReadValue(() => value[i])
        out.push(
          read.ok
            ? normalizeStructuredValue(read.value, depth + 1, budget, knownIdentifiers)
            : SIGN_IN_DIAGNOSTIC_HIDDEN
        )
      }
      return budget.overflowed ? SIGN_IN_DIAGNOSTIC_HIDDEN : out
    }
  } catch {
    budget.overflowed = true
    return SIGN_IN_DIAGNOSTIC_HIDDEN
  }

  const out: Record<string, unknown> = {}
  return walkBoundedOwnEntries(value, out, depth, budget, knownIdentifiers, false)
    ? out
    : SIGN_IN_DIAGNOSTIC_HIDDEN
}

export type SignInDiagnosticSanitizeOptions = {
  knownIdentifiers?: readonly string[]
  maxOutputChars?: number
}

/**
 * Bounded, linear-time sanitizer for sign-in diagnostics shown in `Show details` and `Copy error`.
 * Walks structured objects/Errors/JSON strings with strict pre-allocation node, depth, and aggregate
 * byte budgets, failing closed to `[hidden]` on overflow or malformed secret-bearing payloads.
 */
export function sanitizeSignInDiagnostic(
  input: unknown,
  options: SignInDiagnosticSanitizeOptions = {}
): string {
  const maxChars = options.maxOutputChars ?? SIGN_IN_DIAGNOSTIC_MAX_OUTPUT_CHARS
  if (input === null || input === undefined) {
    return ''
  }

  const budget: WalkBudget = { nodes: 0, bytes: 0, overflowed: false, seen: new WeakSet() }
  const normalized = normalizeStructuredValue(input, 0, budget, options.knownIdentifiers)
  if (budget.overflowed) {
    return SIGN_IN_DIAGNOSTIC_HIDDEN
  }

  let text: string
  if (typeof normalized === 'string') {
    text = normalized
  } else {
    try {
      text = JSON.stringify(normalized, null, 2) ?? ''
    } catch {
      return SIGN_IN_DIAGNOSTIC_HIDDEN
    }
    // Second pass catches any key/value pair that became contiguous only after serialization.
    text = scrubSignInDiagnosticText(text, options.knownIdentifiers)
  }

  if (text.length <= maxChars) {
    return text
  }
  const suffix = '\n…[truncated]'
  return `${text.slice(0, Math.max(0, maxChars - suffix.length))}${suffix}`
}
