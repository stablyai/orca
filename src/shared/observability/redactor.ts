import {
  HORIZONTAL_SPACE,
  QUOTED_LINE_VALUE,
  isCredentialName,
  isShortPasswordName,
  redactCredentialAssignments,
  redactShortPasswordAssignments
} from './credential-assignment-redaction'
import { ESCAPE, replaceSecretKeys } from './secret-key-shapes'
import { isServerPathKey, redactServerPaths } from './server-path-redaction'

// Apply idempotent redaction at sink write, bundle collection and server ingest.
// Server mode also strips product-telemetry identity keys.
// Envelope bounds limit size; truncating attributes would lose diagnostic stack tails.

// With what is left of a value the shared key list took a part of.
const STANDALONE_BEARER =
  /\bBearer\s+(?:\[redacted:[\w-]+\](?=\.*[\w~+/=-]))?[A-Za-z0-9._~+/=-]+(?:\[redacted:[\w-]+\][A-Za-z0-9._~+/=-]*)*/gi

// Directly after an escape such as `\n` or `%22`, whose last character reads as part of the word. Not inside a
// folder name such as `Data%20Bearer x Files`, where a marker would cut the path short.
export const bearerAfterEscape = (space: string): string =>
  String.raw`Bearer(?<=${ESCAPE}Bearer)(?<![\\/][^\s\\/:,;!?"'\x60<>)=]{0,100}%[\da-f]{2,8}Bearer)${space}+`
const MARKER = String.raw`\[redacted:[\w-]+\]`
// Not when it may hold the start of a label, address or path, which the rules for those would then miss.
const NO_LABEL = '(?<!(?:key|token|secret|pass(?:word|wd|phrase)?|pwd|bearer|authorization))'
const SLASH = String.raw`(?<=[A-Za-z0-9./])\/(?!(?:Users|home)\/)`
const JOINED_ON = String.raw`:\S|\\\/|(?<=~)\\|["']\w`
// With a digit, so prose stays.
export const bearerValue = (length: number): string =>
  String.raw`(?=(?:[A-Za-z._~+/-]|${MARKER}){0,200}\d)` +
  String.raw`(?:[A-Za-z0-9._~+-]|${SLASH}|${MARKER}){${length},}` +
  String.raw`${NO_LABEL}=*(?![A-Za-z0-9._~+/=-]|${JOINED_ON})`
/** Keep group 1, the word and its space: the rules that run later then find the same text before the value. */
export const bearerValueAfterEscape = (space: string, length: number): RegExp =>
  new RegExp(`(${bearerAfterEscape(space)})${bearerValue(length)}`, 'gi')
const BEARER_VALUE_AFTER_ESCAPE = bearerValueAfterEscape(String.raw`\s`, 1)

// A percent sign, also when it is encoded again.
const PERCENT = '%(?:25){0,3}'
// After a whole escape or no letter or digit. Not in the user part of a URL, which has its own rules.
const BEARER_WORD =
  String.raw`Bearer(?<=(?:(?<![A-Za-z0-9])|${ESCAPE})Bearer)` +
  String.raw`(?<!:\/\/[^\s\/?#&,;"'\x60]{0,100}Bearer)`
/**
 * The value alone after `Bearer%20`, `Bearer+` or `Bearer\u0020`, with a digit and at least `length` long.
 * Run it after the other rules, so it takes nothing from them. Another pass may follow: the limits on what
 * is joined on keep the labels, addresses and paths it looks for.
 */
export function bearerValueAfterEncodedSpace(length: number): RegExp {
  const valueAfter = (space: string, plus: string): string => {
    const more = String.raw`${PERCENT}(?:2[BF]|3D|7E)|\[redacted(?::[\w-]+|[_-]secret)?\]`
    const char = String.raw`(?:[\w.~${plus}-]|${SLASH}|${more})`
    return (
      String.raw`(?<=${BEARER_WORD}${space})(?!\/)(?=(?:(?!\d)${char}){0,200}\d)` +
      String.raw`${char}{${length - 1},}(?!\.)${char}${NO_LABEL}=*` +
      String.raw`(?!\.*(?:[\w~${plus}/=-]|${more})|[.%+]*(?:(?:%\w*)?@|\\{1,4}u002[bf]|${JOINED_ON}))`
    )
  }
  // Where a plus is the space, it ends the value. After another space it is part of it.
  const afterPlus = valueAfter(String.raw`\+`, '')
  const afterCode = valueAfter(String.raw`(?:${PERCENT}20|\\{1,4}u0020)`, '+')
  return new RegExp(`${afterPlus}|${afterCode}`, 'gi')
}
const BEARER_VALUE_AFTER_ENCODED_SPACE = bearerValueAfterEncodedSpace(16)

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

function replaceMixedToken(pattern: RegExp): (input: string, marker: string) => string {
  return (input, marker) =>
    input.replace(pattern, (match, body: string) => (hasMixedTokenChars(body) ? marker : match))
}

type ProviderPattern =
  | { tag: string; re: RegExp }
  | { tag: string; replace: (input: string, marker: string) => string }

// Radius reads its gateway credential from these names. The label stays readable, the value does not.
const RADIUS_ENV_ASSIGNMENT =
  /(?<![A-Za-z0-9_])(RADIUS_API_KEY|RADIUS_REFRESH_TOKEN|PI_RADIUS_GATEWAY)([ \t]*=[ \t]*)((?:"[^"\r\n]*"|'[^'\r\n]*'|(?:Bearer[ \t]+)?\S+))/g

function replaceRadiusEnvValues(input: string, marker: string): string {
  return input.replace(
    RADIUS_ENV_ASSIGNMENT,
    (match, name: string, separator: string, value: string) =>
      value.startsWith('[redacted:') ? match : `${name}${separator}${marker}`
  )
}

// Looser than the shared key list, which runs first. sk-ant- before sk-, so it keeps its tag.
const PROVIDER_PATTERNS: ProviderPattern[] = [
  { tag: 'anthropic-key', re: /sk-ant-[a-zA-Z0-9_-]{40,}/g },
  { tag: 'openai-key', re: /sk-(?:proj-)?[a-zA-Z0-9_-]{32,}/g },
  { tag: 'github-token', re: /gh[pousr]_[A-Za-z0-9]{36,}/g },
  { tag: 'github-token', re: /github_pat_[A-Za-z0-9_]{22,}/g },
  { tag: 'gitlab-token', replace: replaceMixedToken(GITLAB_PAT_RE) },
  {
    tag: 'aws-access-key-id',
    re: /AKIA[0-9A-Z]{16}|(?<![A-Za-z0-9])ASIA[0-9A-Z]{16}(?![A-Za-z0-9])/g
  },
  {
    tag: 'aws-secret-access-key',
    re: /aws_secret_access_key\s*[:=]\s*[A-Za-z0-9/+=]{40}/gi
  },
  { tag: 'env-value', replace: replaceRadiusEnvValues },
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
// The user is a [redacted:x] marker, or opens with no bracket and may hold markers (%20[redacted:x]),
// so no IPv6 host is one; file:// has a drive.
// A marker holds no /, which keeps a failed scan from running into the rest of the text.
const URL_PASSWORD =
  /(\b(?!file:)[a-z][a-z0-9+.-]{1,31}:\/\/)(?:\[redacted[\w:-]*\]|(?!\[)[^\s/:?#"<>[\]]*(?:\[redacted[\w:-]*\][^\s/:?#"<>[\]]*)*):(?!\d{1,5}[,;'`)\]}|&?#\\])(?:(?:[^\s/?#"<>]*@)?[^\s/?#"<>@:=]*[?#][^\s/:="<>]*|[^\s/?#"<>]*|[^\s/@"<>]+)@(?!sha\d+:(?!\d{1,5}(?:[^0-9a-f]|$)))/gi

// `--token value` has no = or : for the rules above. Precision first: only a token-shaped value is
// hidden, and only when an argument can end right after it. Short, dotted or unusual ones stay.
const FLAG_ARGUMENT =
  /(?<![\w-])(--(?!no-|with-)([a-z][\w-]*)[ \t]+((?:\\?["'])?))((?:(?<=["'])-)?[a-z0-9_~+][a-z0-9_~+-]*={0,2})(?=\3(?:$|[\s)\]};,|&><]|(?<=["']):(?:\s|$)|(?:\\?"|['`])(?=$|[\s)\]};,|&><"'`:])))/gi

// Only a closed quote, an explicit separator or a prior environment pass can delimit log fields.
const MARKED_FIELD = String.raw`(?:(?<quote>\\?["'])\[redacted:labeled-kv\]\k<quote>|\[redacted:env-value\])(?=(?:[ \t]+[a-z][\w-]*=[\w.-]+)+[ \t]*$)`
// Match whole multiline .env values, including Bearer tails, but skip empty values.
const ENV_LINE = new RegExp(
  String.raw`^${HORIZONTAL_SPACE}([A-Z_][A-Z0-9_]*)${HORIZONTAL_SPACE}=${HORIZONTAL_SPACE}(?:${MARKED_FIELD}|${QUOTED_LINE_VALUE}${HORIZONTAL_SPACE}|\S.*)`,
  'my'
)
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
  // Before the other rules: a path or label before it would take its "Bearer" and leave the value.
  return out.replace(BEARER_VALUE_AFTER_ESCAPE, '$1[redacted:labeled-kv]')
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
    .replace(BEARER_VALUE_AFTER_ENCODED_SPACE, '[redacted:labeled-kv]')
}

/** Idempotent so sink, bundle and server passes can safely repeat. */
export function redactString(input: string, mode: RedactorMode = 'client'): string {
  if (typeof input !== 'string' || input.length === 0) {
    return input
  }
  // Assignment rewrites can otherwise erase the markers identifying whole credentials.
  // Redaction tags are stable identifiers used by external NDJSON tools.
  let out = redactProviderShapes(input)

  out = redactCredentialAssignments(out).replace(STANDALONE_BEARER, '[redacted:labeled-kv]')

  // Provider shapes run first to retain specific tags in URL userinfo.
  out = out.replace(URL_USERINFO, '$1[redacted]@').replace(URL_PASSWORD, '$1[redacted]@')

  // Labeled redaction wins over coincidental .env-shaped substrings.
  out = redactShortPasswordAssignments(redactEnvironmentLines(out))

  out = redactFlagArguments(mode === 'server' ? redactServerPaths(out) : out)
  return out.replace(BEARER_VALUE_AFTER_ENCODED_SPACE, '[redacted:labeled-kv]')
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

function redactEnvironmentLines(input: string): string {
  const parts: string[] = []
  let copiedThrough = 0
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
        parts.push(input.slice(copiedThrough, start), `${match[1]}=[redacted:env-value]`)
        copiedThrough = ENV_LINE.lastIndex
        start = copiedThrough + 1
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
  if (parts.length === 0) {
    return input
  }
  parts.push(input.slice(copiedThrough))
  return parts.join('')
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
