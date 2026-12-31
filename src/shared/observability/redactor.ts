import {
  isCredentialName,
  isShortPasswordName,
  redactCredentialAssignments,
  redactShortPasswordAssignments
} from './credential-assignment-redaction'
import { redactEnvironmentLines } from './environment-line-redaction'
import {
  redactProviderAndKnownSecrets,
  redactRebuiltKnownSecrets,
  STANDALONE_BEARER,
  URL_PASSWORD,
  URL_USERINFO
} from './provider-secret-redaction'
import { isServerPathKey, redactServerPaths } from './server-path-redaction'

// Apply idempotent redaction at sink write, bundle collection and server ingest.
// Server mode also strips product-telemetry identity keys.
// Envelope bounds limit size; truncating attributes would lose diagnostic stack tails.

// `--token value` has no = or : for the rules above. Precision first: only a token-shaped value is
// hidden, and only when an argument can end right after it. Short, dotted or unusual ones stay.
const FLAG_ARGUMENT =
  /(?<![\w-])(--(?!no-|with-)([a-z][\w-]*)[ \t]+((?:\\?["'])?))((?:(?<=["'])-)?[a-z0-9_~+][a-z0-9_~+-]*={0,2})(?=\3(?:$|[\s)\]};,|&><]|(?<=["']):(?:\s|$)|(?:\\?"|['`])(?=$|[\s)\]};,|&><"'`:])))/gi

// Case-insensitive because HTTP header casing varies.
const CLIENT_ATTR_BLOCKLIST = new Set([
  'env',
  'environment',
  'env_vars',
  'api_key',
  'api-key',
  'apikey',
  'authorization',
  'bearer',
  'cookie',
  'password',
  'set-cookie',
  'secret',
  'token',
  'proxy-authorization',
  'headers.authorization'
])

// Strip product-telemetry identity keys so bundles cannot re-identify telemetry history.
const SERVER_ATTR_BLOCKLIST_EXTRA = new Set([
  'install_id',
  'installid',
  'distinct_id',
  'distinctid'
])

export type RedactorMode = 'client' | 'server'

function shouldDropAttributeKey(key: string, mode: RedactorMode): boolean {
  const k = key.toLowerCase()
  const normalized = k.replace(/[^a-z0-9]+/g, '')
  if (CLIENT_ATTR_BLOCKLIST.has(k)) {
    return true
  }
  // Drop secret-key families whose unlabeled values cannot be classified by string rules.
  if (
    isShortPasswordName(key) ||
    /\b(api[-_]?key|token|secret|password|bearer|authorization|private[-_]?key)\b/i.test(key) ||
    /(apikey|token|secret|password|passphrase|authorization|bearer|privkey|privatekey)/.test(
      normalized
    )
  ) {
    return true
  }
  if (mode === 'server' && SERVER_ATTR_BLOCKLIST_EXTRA.has(k)) {
    return true
  }
  return false
}

/** Redacts concrete provider tokens, Bearer values, and URL credentials without rewriting prose or .env lines. */
export function redactProviderTokens(input: string): string {
  if (typeof input !== 'string' || input.length === 0) {
    return input
  }
  return redactRebuiltKnownSecrets(
    redactProviderAndKnownSecrets(input, false)
      .replace(STANDALONE_BEARER, '[redacted:labeled-kv]')
      .replace(URL_USERINFO, '$1[redacted]@')
      .replace(URL_PASSWORD, '$1[redacted]@')
  )
}

/** Idempotent so sink, bundle and server passes can safely repeat. */
export function redactString(input: string, mode: RedactorMode = 'client'): string {
  if (typeof input !== 'string' || input.length === 0) {
    return input
  }
  // Assignment rewrites can otherwise erase the markers identifying whole credentials.
  let out = redactProviderAndKnownSecrets(input, true, mode === 'server')

  out = redactCredentialAssignments(out).replace(STANDALONE_BEARER, '[redacted:labeled-kv]')

  // Provider shapes run first to retain specific tags in URL userinfo.
  out = out.replace(URL_USERINFO, '$1[redacted]@').replace(URL_PASSWORD, '$1[redacted]@')

  // Labeled redaction wins over coincidental .env-shaped substrings.
  out = redactShortPasswordAssignments(redactEnvironmentLines(out))

  // Last, so no rewrite above can leave a remembered value rebuilt from its mask.
  return redactRebuiltKnownSecrets(
    redactFlagArguments(mode === 'server' ? redactServerPaths(out) : out)
  )
}

function redactFlagArguments(input: string): string {
  return input.replace(
    FLAG_ARGUMENT,
    (match, flag: string, name: string, _quote: string, value: string) =>
      isCredentialName(name) && value.length >= 16 && /[a-z]/i.test(value) && /\d/.test(value)
        ? `${flag}[redacted:labeled-kv]`
        : match
  )
}

/** Recurse through containers with cycle protection for error payloads. */
export function redactValue(
  value: unknown,
  mode: RedactorMode = 'client',
  seen = new WeakSet<object>()
): unknown {
  if (value === null || value === undefined) {
    return value
  }
  if (typeof value === 'string') {
    return redactString(value, mode)
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return value
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      return '[Circular]'
    }
    seen.add(value)
    return value.map((entry) => redactValue(entry, mode, seen))
  }
  if (value instanceof Date) {
    return value
  }
  if (typeof value === 'object') {
    if (seen.has(value)) {
      return '[Circular]'
    }
    seen.add(value)
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      // Parsed NDJSON may contain nested auth and identity fields outside attributes.
      if (shouldDropAttributeKey(k, mode)) {
        continue
      }
      out[k] =
        mode === 'server' && typeof v === 'string' && isServerPathKey(k)
          ? '[redacted:path]'
          : redactValue(v, mode, seen)
    }
    return out
  }
  return `[unsupported:${typeof value}]`
}

export function redactAttributes(
  attrs: Readonly<Record<string, unknown>>,
  mode: RedactorMode = 'client'
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(attrs)) {
    if (shouldDropAttributeKey(k, mode)) {
      continue
    }
    out[k] =
      mode === 'server' && typeof v === 'string' && isServerPathKey(k)
        ? '[redacted:path]'
        : redactValue(v, mode)
  }
  return out
}

export type SpanEvent = {
  readonly name: string
  readonly timeUnixNano: string
  readonly attributes: Readonly<Record<string, unknown>>
}

export type SpanExit = {
  readonly _tag: 'Success' | 'Failure' | 'Interrupted'
  readonly cause?: string
}

export type RedactableSpan = {
  readonly name: string
  readonly traceId: string
  readonly spanId: string
  readonly parentSpanId?: string
  readonly kind: string
  readonly startTimeUnixNano: string
  readonly endTimeUnixNano: string
  readonly durationMs: number
  readonly attributes: Readonly<Record<string, unknown>>
  readonly events: readonly SpanEvent[]
  readonly exit: SpanExit
}

/** Return a fresh record; redact exit causes too because stacks can contain secrets. */
export function redactSpan(span: RedactableSpan, mode: RedactorMode = 'client'): RedactableSpan {
  const redactedAttrs = redactAttributes(span.attributes, mode)
  const redactedEvents: SpanEvent[] = span.events.map((ev) => ({
    name: ev.name,
    timeUnixNano: ev.timeUnixNano,
    attributes: redactAttributes(ev.attributes, mode)
  }))
  const exit: SpanExit = span.exit.cause
    ? { _tag: span.exit._tag, cause: redactString(span.exit.cause, mode) }
    : { _tag: span.exit._tag }
  return {
    name: span.name,
    traceId: span.traceId,
    spanId: span.spanId,
    ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
    kind: span.kind,
    startTimeUnixNano: span.startTimeUnixNano,
    endTimeUnixNano: span.endTimeUnixNano,
    durationMs: span.durationMs,
    attributes: redactedAttrs,
    events: redactedEvents,
    exit
  }
}

/** Drops the body of a key block the text starts inside, as its cut BEGIN marker leaves the body
 *  unrecognisable to any pattern. */
export function dropPemBodyCutFromBegin(text: string): string {
  const end = /-----END [A-Z ]+-----/.exec(text)
  return end && text.lastIndexOf('-----BEGIN ', end.index) === -1
    ? text.slice(end.index + end[0].length)
    : text
}

/** Redacts the end of a longer text, which may begin inside a credential: drops the partial first
 *  line and a key block cut from its BEGIN marker. */
export function redactTextTail(tail: string): string {
  return redactString(dropPemBodyCutFromBegin(tail.slice(tail.indexOf('\n') + 1 || tail.length)))
}
