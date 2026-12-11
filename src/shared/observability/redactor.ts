import {
  credentialAssignments,
  redactCredentialAssignments
} from './credential-assignment-redaction'
import { redactKnownSecretValues, type FoundCredential } from './known-secret-values'
import { isServerPathKey, redactServerPaths } from './server-path-redaction'

// Apply idempotent redaction at sink write, bundle collection and server ingest.
// Server mode also strips product-telemetry identity keys.
// Envelope bounds limit size; truncating attributes would lose diagnostic stack tails.

const STANDALONE_BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi

// Stands in for a known value until the detectors below have run. Why this shape: upper-case
// letters only fit a Bearer token, an assignment value, URL userinfo and a .env name, so each
// detector still sees the text around it, and the SECRET ending reads as a credential label.
const KNOWN_VALUE_MARK = 'ORCAREDACTEDKNOWNSECRET'

// Match specific providers first so sk-ant- retains its Anthropic tag.
const PROVIDER_PATTERNS: { tag: string; re: RegExp }[] = [
  { tag: 'anthropic-key', re: /sk-ant-[a-zA-Z0-9_-]{40,}/g },
  { tag: 'openai-key', re: /sk-(?:proj-)?[a-zA-Z0-9_-]{32,}/g },
  { tag: 'github-token', re: /gh[pousr]_[A-Za-z0-9]{36,}/g },
  { tag: 'github-token', re: /github_pat_[A-Za-z0-9_]{22,}/g },
  { tag: 'aws-access-key-id', re: /AKIA[0-9A-Z]{16}/g },
  {
    tag: 'aws-secret-access-key',
    re: /aws_secret_access_key\s*[:=]\s*[A-Za-z0-9/+=]{40}/gi
  },
  {
    tag: 'jwt',
    re: /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g
  },
  { tag: 'slack-token', re: /xox[baprsoe]-[A-Za-z0-9-]{10,}/g },
  {
    tag: 'pem',
    // Keep complete blocks independent and remove unfinished secret suffixes.
    re: /-----BEGIN [A-Z ]+-----[\s\S]*?(?:-----END [A-Z ]+-----|(?![\s\S]))/g
  }
]

// Strip both user:pass@ and token@ while retaining host/path diagnostics.
const URL_USERINFO = /(https?:\/\/)([^/@\s]+)@/g

// Match whole multiline .env values, including Bearer tails, but skip empty values.
const ENV_LINE =
  /^[^\S\r\n\u2028\u2029]*([A-Z_][A-Z0-9_]*)[^\S\r\n\u2028\u2029]*=[^\S\r\n\u2028\u2029]*(\S.*)/my
// Match the engine’s non-ASCII horizontal whitespace semantics (NBSP, BOM…) without crossing lines.
const HORIZONTAL_WHITESPACE_RUN = /[^\S\r\n\u2028\u2029]*/y
// Scan regex line terminators without invoking the regex engine for no-match lines.
const LINE_TERMINATORS = ['\n', '\r', '\u2028', '\u2029'] as const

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
    /\b(api[-_]?key|token|secret|password|bearer|authorization|private[-_]?key)\b/i.test(key) ||
    /(apikey|token|secret|password|authorization|bearer|privkey|privatekey)/.test(normalized)
  ) {
    return true
  }
  if (mode === 'server' && SERVER_ATTR_BLOCKLIST_EXTRA.has(k)) {
    return true
  }
  return false
}

/** Idempotent so sink, bundle and server passes can safely repeat. */
export function redactString(input: string, mode: RedactorMode = 'client'): string {
  if (typeof input !== 'string' || input.length === 0) {
    return input
  }
  // Exact values Orca handed to a program first: no pattern below knows their shape. A credential
  // overlapping or touching one goes whole here, or the value's redaction would split it past
  // matching. A value inside a longer credential gets a mark the detectors below still match across.
  let out = redactKnownSecretValues(input, credentialsAroundKnownValues, KNOWN_VALUE_MARK)

  // Assignment rewrites can otherwise erase the markers identifying whole credentials.
  // Redaction tags are stable identifiers used by external NDJSON tools.
  for (const { tag, re } of PROVIDER_PATTERNS) {
    out = out.replace(re, `[redacted:${tag}]`)
  }

  out = redactCredentialAssignments(out).replace(STANDALONE_BEARER, '[redacted:labeled-kv]')

  // Provider shapes run first to retain specific tags in URL userinfo.
  out = out.replace(URL_USERINFO, '$1[redacted]@')

  // Labeled redaction wins over coincidental .env-shaped substrings.
  out = redactEnvironmentLines(out)

  out = out.replaceAll(KNOWN_VALUE_MARK, '[redacted]')
  return mode === 'server' ? redactServerPaths(out) : out
}

/** Scan horizontal ASCII whitespace directly; defer non-ASCII semantics to the regex engine. */
function skipHorizontalWhitespace(input: string, index: number): number {
  const length = input.length
  while (index < length) {
    const code = input.charCodeAt(index)
    if (code === 0x20 || code === 0x09 || code === 0x0b || code === 0x0c) {
      index++
    } else if (code < 0x80) {
      return index
    } else {
      HORIZONTAL_WHITESPACE_RUN.lastIndex = index
      HORIZONTAL_WHITESPACE_RUN.test(input)
      if (HORIZONTAL_WHITESPACE_RUN.lastIndex === index) {
        return index
      }
      index = HORIZONTAL_WHITESPACE_RUN.lastIndex
    }
  }
  return index
}

/** Each .env-shaped line: where it starts, its name, and where its value starts and ends. */
function* environmentLines(
  input: string
): Generator<{ start: number; name: string; valueStart: number; end: number }> {
  let start = 0
  // Search each terminator kind once per occurrence; -2 is unsearched, -1 exhausted.
  const nextTerminator = [-2, -2, -2, -2]
  while (start < input.length) {
    const content = skipHorizontalWhitespace(input, start)
    if (content === input.length) {
      break
    }
    // Leading whitespace cannot change the first key character; reject impossible starts once.
    const code = input.charCodeAt(content)
    if ((code >= 0x41 && code <= 0x5a) || code === 0x5f) {
      ENV_LINE.lastIndex = start
      const match = ENV_LINE.exec(input)
      if (match) {
        const end = ENV_LINE.lastIndex
        yield { start, name: match[1]!, valueStart: end - match[2]!.length, end }
        start = end + 1
        continue
      }
    }
    let terminator = -1
    for (let kind = 0; kind < LINE_TERMINATORS.length; kind++) {
      let next = nextTerminator[kind]!
      if (next !== -1 && next < content) {
        next = input.indexOf(LINE_TERMINATORS[kind]!, content)
        nextTerminator[kind] = next
      }
      if (next !== -1 && (terminator === -1 || next < terminator)) {
        terminator = next
      }
    }
    if (terminator === -1) {
      break
    }
    start = terminator + 1
  }
}

function redactEnvironmentLines(input: string): string {
  const parts: string[] = []
  let copiedThrough = 0
  for (const line of environmentLines(input)) {
    parts.push(input.slice(copiedThrough, line.start), `${line.name}=[redacted:env-value]`)
    copiedThrough = line.end
  }
  if (parts.length === 0) {
    return input
  }
  parts.push(input.slice(copiedThrough))
  return parts.join('')
}

// What each detector below would redact, found in the original text. A known value can hold the
// start of one (a provider prefix, `Bearer `, a credential label, a URL scheme); once the value is
// marked that start is gone, so its rest goes out with the value instead.
function* credentialsAroundKnownValues(text: string): Generator<FoundCredential> {
  const whole = (match: RegExpExecArray, tag: string): FoundCredential => {
    const reach = { start: match.index, end: match.index + match[0].length }
    return { reach, span: { ...reach, tag } }
  }
  for (const { tag, re } of PROVIDER_PATTERNS) {
    yield* [...text.matchAll(re)].map((match) => whole(match, tag))
  }
  yield* [...text.matchAll(STANDALONE_BEARER)].map((match) => whole(match, 'labeled-kv'))
  for (const match of text.matchAll(URL_USERINFO)) {
    const start = match.index + match[1]!.length
    const { reach } = whole(match, '')
    yield { reach, span: { start, end: start + match[2]!.length, tag: null } }
  }
  for (const { match, start, span } of credentialAssignments(text)) {
    // Inside the quotes, so the assignment pass still reads a quoted value after the mark.
    const end = span.closed ? span.end - span.quoteSize : span.end
    const value = { start: start + span.quoteSize, end, tag: 'labeled-kv' }
    yield { reach: { start: match.index, end: span.end }, span: value }
  }
  for (const line of environmentLines(text)) {
    yield { reach: line, span: { start: line.valueStart, end: line.end, tag: 'env-value' } }
  }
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

/** Redacts the end of a longer text, which may begin inside a credential: drops the partial first
 *  line and a key block cut from its BEGIN marker, which no pattern could recognise any more. */
export function redactTextTail(tail: string): string {
  const lines = tail.slice(tail.indexOf('\n') + 1 || tail.length)
  const end = /-----END [A-Z ]+-----/.exec(lines)
  const begin = lines.indexOf('-----BEGIN ')
  return redactString(
    end && (begin === -1 || begin > end.index) ? lines.slice(end.index + end[0].length) : lines
  )
}
