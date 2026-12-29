import {
  findCredentialAssignmentSpans,
  isShortPasswordName
} from './credential-assignment-redaction'
import { findEnvironmentLines } from './environment-line-redaction'
import { findJwtSpans, replaceJwts } from './jwt-redaction'
import { findServerPathSpans } from './server-path-redaction'
import {
  BEARER_TOKEN_CHARS,
  findKnownSecretSpans,
  hasKnownSecrets,
  replaceMergedSpans,
  type RedactionSpan
} from './known-secret-redaction'

export const STANDALONE_BEARER = new RegExp(String.raw`\bBearer\s+${BEARER_TOKEN_CHARS}+`, 'gi')
// Strip both user:pass@ and token@ while retaining host/path diagnostics.
// After user: a raw delimiter still belongs to the password; before it, it ends the authority.
export const URL_USERINFO = /(https?:\/\/)([^\s/?#"<>]+|[^\s/@:?#"<>]*:[^\s/@]+)@/gi

// Classic 20+-char GitLab PATs (including trailing -/_) and GitLab 17.5+ routable PATs (.01.<crc>).
const GITLAB_PAT_RE =
  /(?<![A-Za-z0-9])glpat-([A-Za-z0-9_-]{20,}(?:\.[0-9a-zA-Z]{2}\.[0-9a-zA-Z]{7,})?)/g
// xAI (Grok) API keys (`xai-` followed by 40+ alphanumeric chars).
const XAI_API_KEY_RE = /(?<![A-Za-z0-9_-])xai-([A-Za-z0-9]{40,})(?![A-Za-z0-9_-])/g
// Linear personal API keys (`lin_api_` followed by 40+ alphanumeric chars).
const LINEAR_API_KEY_RE = /(?<![A-Za-z0-9_-])lin_api_([A-Za-z0-9]{40,})(?![A-Za-z0-9_-])/g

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

// Match specific providers first so sk-ant- retains its Anthropic tag.
const PROVIDER_PATTERNS: ProviderPattern[] = [
  { tag: 'anthropic-key', re: /sk-ant-[a-zA-Z0-9_-]{40,}/g },
  { tag: 'openai-key', re: /sk-(?:proj-)?[a-zA-Z0-9_-]{32,}/g },
  { tag: 'xai-api-key', ...mixedToken(XAI_API_KEY_RE) },
  { tag: 'github-token', re: /gh[pousr]_[A-Za-z0-9]{36,}/g },
  { tag: 'github-token', re: /github_pat_[A-Za-z0-9_]{22,}/g },
  { tag: 'gitlab-token', ...mixedToken(GITLAB_PAT_RE) },
  { tag: 'google-api-key', re: /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])/g },
  {
    tag: 'aws-access-key-id',
    re: /AKIA[0-9A-Z]{16}|(?<![A-Za-z0-9])ASIA[0-9A-Z]{16}(?![A-Za-z0-9])/g
  },
  {
    tag: 'aws-secret-access-key',
    re: /aws_secret_access_key\s*[:=]\s*[A-Za-z0-9/+=]{40}/gi
  },
  // Same matches as /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, without its
  // rescan of a long run from every "eyJ" inside it.
  { tag: 'jwt', replace: replaceJwts, find: findJwtSpans },
  { tag: 'slack-token', re: /xox[baprsoe]-[A-Za-z0-9-]{10,}/g },
  { tag: 'slack-token', re: /(?<![A-Za-z0-9])xapp-\d-[A-Za-z0-9-]{10,}/g },
  { tag: 'linear-api-key', ...mixedToken(LINEAR_API_KEY_RE) },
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
    let out = input
    for (const pattern of PROVIDER_PATTERNS) {
      const marker = `[redacted:${pattern.tag}]`
      out = 're' in pattern ? out.replace(pattern.re, marker) : pattern.replace(out, marker)
    }
    return out
  }
  // Found in the original text and merged, so neither kind can leave part of the other visible.
  const spans: RedactionSpan[] = findKnownSecretSpans(input, BUILT_IN_MASK_TAGS)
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
  if (assignments) {
    spans.push(...findCredentialAssignmentSpans(input))
    // A remembered label such as DB_PASS would otherwise hide its value from the later short-password pass.
    spans.push(...findCredentialAssignmentSpans(input, isShortPasswordName))
    for (const line of findEnvironmentLines(input)) {
      spans.push({ start: line.valueStart, end: line.end, mask: '[redacted:env-value]' })
    }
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

/** Masks remembered values a later pass's rewrite rebuilt from a mask and the text beside it. */
export function redactRebuiltKnownSecrets(input: string): string {
  return hasKnownSecrets()
    ? replaceMergedSpans(input, findKnownSecretSpans(input, BUILT_IN_MASK_TAGS))
    : input
}
