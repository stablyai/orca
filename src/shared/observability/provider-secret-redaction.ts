import {
  findCredentialAssignmentSpans,
  findCredentialFlagSpans,
  isShortPasswordName
} from './credential-assignment-redaction'
import { findEnvironmentLines, type EnvironmentLine } from './environment-line-redaction'
import {
  ESCAPE,
  findSecretKeySpans,
  replaceSecretKeys,
  SECRET_KEY_KINDS
} from './secret-key-shapes'
import { findServerPathSpans } from './server-path-redaction'
import {
  BEARER_TOKEN_CHARS,
  findKnownSecretSpans,
  hasKnownSecrets,
  replaceMergedSpans,
  type RedactionSpan
} from './known-secret-redaction'

// With what is left of a value the shared key list took a part of.
export const STANDALONE_BEARER = new RegExp(
  String.raw`\bBearer\s+(?:\[redacted:[\w-]+\](?=\.*[\w~+/=-]))?${BEARER_TOKEN_CHARS}+(?:\[redacted:[\w-]+\]${BEARER_TOKEN_CHARS}*)*`,
  'gi'
)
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
export const BEARER_VALUE_AFTER_ENCODED_SPACE = bearerValueAfterEncodedSpace(16)

// Strip both user:pass@ and token@ while retaining host/path diagnostics.
// After user: a raw delimiter still belongs to the password; before it, it ends the authority.
export const URL_USERINFO = /(https?:\/\/)([^\s/?#"<>]+|[^\s/@:?#"<>]*:[^\s/@]+)@/gi
// Other schemes keep a bare user (ssh://git@host); only user:password@ goes; the user may hold @.
// The password may mix @ with # or ?. It goes past the first # or ? to a later @ only when no :
// or = sits between the @ before that mark and the later @, so a key=value stays whole for the
// rules that run after this one.
// Digits are a port only before a character that ends an address in text (redis://c:6379,a@b.c);
// 12.x or 2024!x is a password. An image tag before @sha256:<hex> stays; @sha256:5432 is a host.
// The user is a [redacted:x] marker, or opens with no bracket and may hold markers (%20[redacted:x]),
// so no IPv6 host is one; file:// has a drive.
// A marker holds no /, which keeps a failed scan from running into the rest of the text.
export const URL_PASSWORD =
  /(\b(?!file:)[a-z][a-z0-9+.-]{1,31}:\/\/)(?:\[redacted[\w:-]*\]|(?!\[)[^\s/:?#"<>[\]]*(?:\[redacted[\w:-]*\][^\s/:?#"<>[\]]*)*):(?!\d{1,5}[,;'`)\]}|&?#\\])(?:(?:[^\s/?#"<>]*@)?[^\s/?#"<>@:=]*[?#][^\s/:="<>]*|[^\s/?#"<>]*|[^\s/@"<>]+)@(?!sha\d+:(?!\d{1,5}(?:[^0-9a-f]|$)))/gi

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

function mixedToken(pattern: RegExp): {
  replace: (input: string, marker: string) => string
  find: (input: string) => { start: number; end: number }[]
} {
  return {
    replace: (input, marker) =>
      input.replace(pattern, (match, body: string) => (hasMixedTokenChars(body) ? marker : match)),
    find: (input) =>
      [...input.matchAll(pattern)]
        .filter((m) => hasMixedTokenChars(m[1]!))
        .map((m) => ({ start: m.index, end: m.index + m[0].length }))
  }
}

type ProviderPattern =
  | { tag: string; re: RegExp }
  | {
      tag: string
      replace: (input: string, marker: string) => string
      find: (input: string) => { start: number; end: number }[]
    }

// Looser than the shared key list, which runs first. sk-ant- before sk-, so it keeps its tag.
const PROVIDER_PATTERNS: ProviderPattern[] = [
  { tag: 'anthropic-key', re: /sk-ant-[a-zA-Z0-9_-]{40,}/g },
  { tag: 'openai-key', re: /sk-(?:proj-)?[a-zA-Z0-9_-]{32,}/g },
  { tag: 'github-token', re: /gh[pousr]_[A-Za-z0-9]{36,}/g },
  { tag: 'github-token', re: /github_pat_[A-Za-z0-9_]{22,}/g },
  { tag: 'gitlab-token', ...mixedToken(GITLAB_PAT_RE) },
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

const BUILT_IN_MASK_TAGS: ReadonlySet<string> = new Set([
  'labeled-kv',
  'env-value',
  'path',
  ...SECRET_KEY_KINDS,
  ...PROVIDER_PATTERNS.map(({ tag }) => tag)
])

// Redaction tags are stable identifiers used by external NDJSON tools.
// `assignments` adds credential-assignment and .env value coverage, as redactString applies them.
// `serverPaths` adds the server-bound path coverage, which a remembered path root would otherwise break.
export function redactProviderAndKnownSecrets(
  input: string,
  assignments: boolean,
  serverPaths = false
): string {
  // Once a value is remembered, every mask goes through the merge so none can rebuild it.
  if (!hasKnownSecrets()) {
    let out = replaceSecretKeys(input, (kind) => `[redacted:${kind}]`)
    for (const pattern of PROVIDER_PATTERNS) {
      const marker = `[redacted:${pattern.tag}]`
      out = 're' in pattern ? out.replace(pattern.re, marker) : pattern.replace(out, marker)
    }
    // Before the other rules: a path or label before it would take its "Bearer" and leave the value.
    return out.replace(BEARER_VALUE_AFTER_ESCAPE, '$1[redacted:labeled-kv]')
  }
  // Found in the original text and merged, so neither kind can leave part of the other visible.
  const spans: RedactionSpan[] = findKnownSecretSpans(input, BUILT_IN_MASK_TAGS)
  for (const { start, end, kind } of findSecretKeySpans(input)) {
    spans.push({ start, end, mask: `[redacted:${kind}]` })
  }
  for (const pattern of PROVIDER_PATTERNS) {
    const mask = `[redacted:${pattern.tag}]`
    const found =
      're' in pattern
        ? [...input.matchAll(pattern.re)].map((m) => ({
            start: m.index,
            end: m.index + m[0].length
          }))
        : pattern.find(input)
    spans.push(...found.map((span) => ({ ...span, mask })))
  }
  // A known value can be a credential label, URL scheme or .env key, so the coverage those
  // shapes give comes from the original text too.
  for (const match of input.matchAll(URL_USERINFO)) {
    const start = match.index + match[1]!.length
    spans.push({ start, end: start + match[2]!.length, mask: '[redacted]' })
  }
  for (const match of input.matchAll(URL_PASSWORD)) {
    const start = match.index + match[1]!.length
    spans.push({ start, end: match.index + match[0].length - 1, mask: '[redacted]' })
  }
  if (assignments) {
    const credentials = findCredentialAssignmentSpans(input)
    spans.push(...credentials)
    const credentialByStart = new Map<number, RedactionSpan>()
    for (const span of credentials) {
      if (!credentialByStart.has(span.start)) {
        credentialByStart.set(span.start, span)
      }
    }
    // A remembered label such as DB_PASS would otherwise hide its value from the later short-password pass.
    spans.push(...findCredentialAssignmentSpans(input, isShortPasswordName))
    // A remembered flag name or value prefix would otherwise hide the rest of the value from the flag pass.
    spans.push(...findCredentialFlagSpans(input))
    for (const line of findEnvironmentLines(input)) {
      const end = quotedCredentialEnd(input, line, credentialByStart) ?? line.end
      spans.push({ start: line.valueStart, end, mask: '[redacted:env-value]' })
    }
  }
  for (const match of input.matchAll(BEARER_VALUE_AFTER_ESCAPE)) {
    spans.push({
      start: match.index + match[1]!.length,
      end: match.index + match[0].length,
      mask: '[redacted:labeled-kv]'
    })
  }
  for (const match of input.matchAll(STANDALONE_BEARER)) {
    spans.push({
      start: match.index,
      end: match.index + match[0].length,
      mask: '[redacted:labeled-kv]'
    })
  }
  if (serverPaths) {
    spans.push(...findServerPathSpans(input))
  }
  return replaceMergedSpans(input, spans)
}

// The log fields that may follow a closed credential quote, as the environment pass keeps them.
const LOG_FIELDS_TO_LINE_END = /(?:[ \t]+[a-z][\w-]*=[\w.-]+)+[ \t]*$/my

/** Where a quoted credential value ends when log fields follow it on its line, so they stay. */
function quotedCredentialEnd(
  input: string,
  line: EnvironmentLine,
  credentialByStart: ReadonlyMap<number, RedactionSpan>
): number | undefined {
  if (!/^\\?["']/.test(input.slice(line.valueStart, line.valueStart + 2))) {
    return undefined
  }
  const field = credentialByStart.get(line.valueStart)
  if (!field || field.end >= line.end) {
    return undefined
  }
  LOG_FIELDS_TO_LINE_END.lastIndex = field.end
  return LOG_FIELDS_TO_LINE_END.test(input) ? field.end : undefined
}

/** Masks remembered values a later pass's rewrite rebuilt from a mask and the text beside it. */
export function redactRebuiltKnownSecrets(input: string): string {
  return hasKnownSecrets()
    ? replaceMergedSpans(input, findKnownSecretSpans(input, BUILT_IN_MASK_TAGS))
    : input
}
