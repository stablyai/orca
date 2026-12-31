import {
  credentialAssignments,
  isCredentialName,
  isShortPasswordName,
  redactCredentialAssignments,
  redactShortPasswordAssignments
} from './credential-assignment-redaction'
import { environmentLines, redactEnvironmentLines } from './env-line-redaction'
import { redactKnownSecretValues, type FoundCredential } from './known-secret-values'
import { replaceSecretKeys, secretKeySpans } from './secret-key-shapes'
import { isServerPathKey, redactServerPaths } from './server-path-redaction'

// Apply idempotent redaction at sink write, bundle collection and server ingest.
// Server mode also strips product-telemetry identity keys.
// Envelope bounds limit size; truncating attributes would lose diagnostic stack tails.

// With what is left of a value the shared key list took a part of.
const STANDALONE_BEARER =
  /\bBearer\s+(?:\[redacted:[\w-]+\](?=\.*[\w~+/=-]))?[A-Za-z0-9._~+/=-]+(?:\[redacted:[\w-]+\][A-Za-z0-9._~+/=-]*)*/gi

// Stands in for a known value until the detectors below have run. Why this shape: upper-case
// letters only fit a Bearer token, an assignment value, URL userinfo and a .env name, so each
// detector still sees the text around it, and the SECRET ending reads as a credential label.
const KNOWN_VALUE_MARK = 'ORCAREDACTEDKNOWNSECRET'

// Classic 20+-char GitLab PATs (including trailing -/_) and GitLab 17.5+ routable PATs (.01.<crc>).
const GITLAB_PAT_RE =
  /(?<![A-Za-z0-9])glpat-([A-Za-z0-9_-]{20,}(?:\.[0-9a-zA-Z]{2}\.[0-9a-zA-Z]{7,})?)/g

// Require mixed case or letters with digits so worded/repeated placeholders stay readable.
function hasMixedTokenChars(body: string): boolean {
  const hasLower = /[a-z]/.test(body)
  const hasUpper = /[A-Z]/.test(body)
  const hasDigit = /\d/.test(body)
  return (hasLower && hasUpper) || (hasDigit && (hasLower || hasUpper))
}

function mixedTokenPattern(pattern: RegExp) {
  return {
    replace: (input: string, marker: string) =>
      input.replace(pattern, (match, body: string) => (hasMixedTokenChars(body) ? marker : match)),
    *find(input: string): Generator<{ start: number; end: number }> {
      for (const match of input.matchAll(pattern)) {
        if (hasMixedTokenChars(match[1]!)) {
          yield { start: match.index, end: match.index + match[0].length }
        }
      }
    }
  }
}

type ProviderPattern =
  | { tag: string; re: RegExp }
  | {
      tag: string
      replace: (input: string, marker: string) => string
      // What `replace` would redact, so a token around a known value can go whole.
      find: (input: string) => Iterable<{ start: number; end: number }>
    }

// Looser than the shared key list, which runs first. sk-ant- before sk-, so it keeps its tag.
const PROVIDER_PATTERNS: ProviderPattern[] = [
  { tag: 'anthropic-key', re: /sk-ant-[a-zA-Z0-9_-]{40,}/g },
  { tag: 'openai-key', re: /sk-(?:proj-)?[a-zA-Z0-9_-]{32,}/g },
  { tag: 'github-token', re: /gh[pousr]_[A-Za-z0-9]{36,}/g },
  { tag: 'github-token', re: /github_pat_[A-Za-z0-9_]{22,}/g },
  { tag: 'gitlab-token', ...mixedTokenPattern(GITLAB_PAT_RE) },
  {
    tag: 'aws-access-key-id',
    re: /AKIA[0-9A-Z]{16}|(?<![A-Za-z0-9])ASIA[0-9A-Z]{16}(?![A-Za-z0-9])/g
  },
  {
    tag: 'aws-secret-access-key',
    re: /aws_secret_access_key\s*[:=]\s*[A-Za-z0-9/+=]{40}/gi
  },
  { tag: 'slack-token', re: /xox[baprsoe]-[A-Za-z0-9-]{10,}/g },
  { tag: 'slack-token', re: /(?<![A-Za-z0-9])xapp-\d-[A-Za-z0-9-]{10,}/g },
  {
    tag: 'pem',
    // Keep complete blocks independent and remove unfinished secret suffixes.
    re: /-----BEGIN [A-Z ]+-----[\s\S]*?(?:-----END [A-Z ]+-----|(?![\s\S]))/g
  }
]

// Strip both user:pass@ and token@ while retaining host/path diagnostics.
// After user: a raw delimiter still belongs to the password; before it, it ends the authority.
const URL_USERINFO = /(https?:\/\/)(?:[^\s/?#"<>]+|[^\s/@:?#"<>]*:[^\s/@]+)@/gi
// Other schemes keep a bare user (ssh://git@host); only user:password@ goes; the user may hold @.
// The password may mix @ with # or ?. It goes past the first # or ? to a later @ only when no :
// or = sits between the @ before that mark and the later @, so a key=value stays whole for the
// rules that run after this one.
// Digits are a port only before a character that ends an address in text (redis://c:6379,a@b.c);
// 12.x or 2024!x is a password. An image tag before @sha256:<hex> stays; @sha256:5432 is a host.
// The user is a [redacted:x] marker or has no bracket, so no IPv6 host is one; file:// has a drive.
// A marker holds no /, which keeps a failed scan from running into the rest of the text.
const URL_PASSWORD =
  /(\b(?!file:)[a-z][a-z0-9+.-]{1,31}:\/\/)(?:\[redacted[\w:-]*\]|[^\s/:?#"<>[\]]*):(?!\d{1,5}[,;'`)\]}|&?#\\])(?:(?:[^\s/?#"<>]*@)?[^\s/?#"<>@:=]*[?#][^\s/:="<>]*|[^\s/?#"<>]*|[^\s/@"<>]+)@(?!sha\d+:(?!\d{1,5}(?:[^0-9a-f]|$)))/gi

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

function redactProviderShapes(input: string): string {
  let out = replaceSecretKeys(input, (kind) => `[redacted:${kind}]`)
  for (const pattern of PROVIDER_PATTERNS) {
    const marker = `[redacted:${pattern.tag}]`
    out = 're' in pattern ? out.replace(pattern.re, marker) : pattern.replace(out, marker)
  }
  return out
}

/** Redacts concrete provider tokens, Bearer values, and URL credentials without rewriting prose or .env lines. */
export function redactProviderTokens(input: string): string {
  if (typeof input !== 'string' || input.length === 0) {
    return input
  }
  return redactProviderShapes(input)
    .replace(STANDALONE_BEARER, '[redacted:labeled-kv]')
    .replace(URL_USERINFO, '$1[redacted]@')
    .replace(URL_PASSWORD, '$1[redacted]@')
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
  out = redactProviderShapes(out)

  out = redactCredentialAssignments(out).replace(STANDALONE_BEARER, '[redacted:labeled-kv]')

  // Provider shapes run first to retain specific tags in URL userinfo.
  out = out.replace(URL_USERINFO, '$1[redacted]@').replace(URL_PASSWORD, '$1[redacted]@')

  // Labeled redaction wins over coincidental .env-shaped substrings.
  out = redactShortPasswordAssignments(redactEnvironmentLines(out))

  out = out.replaceAll(KNOWN_VALUE_MARK, '[redacted]')
  return redactFlagArguments(mode === 'server' ? redactServerPaths(out) : out)
}

function isFlagCredential(name: string, value: string): boolean {
  return isCredentialName(name) && value.length >= 16 && /[a-z]/i.test(value) && /\d/.test(value)
}

function redactFlagArguments(input: string): string {
  return input.replace(
    FLAG_ARGUMENT,
    (match, flag: string, name: string, _quote: string, value: string) =>
      isFlagCredential(name, value) ? `${flag}[redacted:labeled-kv]` : match
  )
}

// What each detector below would redact, found in the original text. A known value can hold the
// start of one (a provider prefix, `Bearer `, a credential label, a URL scheme); once the value is
// marked that start is gone, so its rest goes out with the value instead.
function* credentialsAroundKnownValues(text: string): Generator<FoundCredential> {
  const whole = (match: RegExpExecArray, tag: string): FoundCredential => {
    const reach = { start: match.index, end: match.index + match[0].length }
    return { reach, span: { ...reach, tag } }
  }
  for (const { kind, ...reach } of secretKeySpans(text)) {
    yield { reach, span: { ...reach, tag: kind } }
  }
  for (const pattern of PROVIDER_PATTERNS) {
    if ('re' in pattern) {
      yield* [...text.matchAll(pattern.re)].map((match) => whole(match, pattern.tag))
      continue
    }
    for (const reach of pattern.find(text)) {
      yield { reach, span: { ...reach, tag: pattern.tag } }
    }
  }
  yield* [...text.matchAll(STANDALONE_BEARER)].map((match) => whole(match, 'labeled-kv'))
  for (const match of text.matchAll(URL_USERINFO)) {
    const start = match.index + match[1]!.length
    const { reach } = whole(match, '')
    // Up to the `@`, which stays.
    yield { reach, span: { start, end: reach.end - 1, tag: null } }
  }
  for (const match of text.matchAll(URL_PASSWORD)) {
    const { reach } = whole(match, '')
    yield { reach, span: { start: match.index + match[1]!.length, end: reach.end - 1, tag: null } }
  }
  yield* assignmentsAround(text, isCredentialName)
  for (const line of environmentLines(text)) {
    yield { reach: line, span: { start: line.valueStart, end: line.end, tag: 'env-value' } }
  }
  // Short password names go last, as in `redactString`.
  yield* assignmentsAround(text, isShortPasswordName)
  for (const match of text.matchAll(FLAG_ARGUMENT)) {
    const [, flag, name, , value] = match as unknown as [string, string, string, string, string]
    if (isFlagCredential(name, value)) {
      const start = match.index + flag.length
      const reach = { start: match.index, end: start + value.length }
      yield { reach, span: { start, end: reach.end, tag: 'labeled-kv' } }
    }
  }
}

function* assignmentsAround(
  text: string,
  isCredential: (name: string) => boolean
): Generator<FoundCredential> {
  for (const { match, valueStart, span } of credentialAssignments(text, isCredential)) {
    // Inside the quotes, so the assignment pass still reads a quoted value after the mark.
    const end = span.closed ? span.end - span.quoteSize : span.end
    const value = { start: valueStart + span.quoteSize, end, tag: 'labeled-kv' }
    yield { reach: { start: match.index, end: span.end }, span: value }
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
