import { findCredentialAssignmentSpans } from './credential-assignment-redaction'
import { findJwtSpans, replaceJwts } from './jwt-redaction'
import {
  findKnownSecretSpans,
  replaceMergedSpans,
  type RedactionSpan
} from './known-secret-redaction'

export const STANDALONE_BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi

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
  { tag: 'github-token', re: /gh[pousr]_[A-Za-z0-9]{36,}/g },
  { tag: 'github-token', re: /github_pat_[A-Za-z0-9_]{22,}/g },
  { tag: 'aws-access-key-id', re: /AKIA[0-9A-Z]{16}/g },
  {
    tag: 'aws-secret-access-key',
    re: /aws_secret_access_key\s*[:=]\s*[A-Za-z0-9/+=]{40}/gi
  },
  // Same matches as /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, without its
  // rescan of a long run from every "eyJ" inside it.
  { tag: 'jwt', replace: replaceJwts, find: findJwtSpans },
  { tag: 'slack-token', re: /xox[baprsoe]-[A-Za-z0-9-]{10,}/g },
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
export function redactProviderAndKnownSecrets(input: string, assignments: boolean): string {
  const known = findKnownSecretSpans(input, BUILT_IN_MASK_TAGS)
  if (known.length === 0) {
    let out = input
    for (const pattern of PROVIDER_PATTERNS) {
      const marker = `[redacted:${pattern.tag}]`
      out = 're' in pattern ? out.replace(pattern.re, marker) : pattern.replace(out, marker)
    }
    return out
  }
  // Found in the original text and merged, so neither kind can leave part of the other visible.
  const spans: RedactionSpan[] = [...known]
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
  if (assignments) {
    // A known value can be a credential label, so assignment coverage comes from the original text.
    spans.push(...findCredentialAssignmentSpans(input))
  }
  for (const match of input.matchAll(STANDALONE_BEARER)) {
    spans.push({
      start: match.index,
      end: match.index + match[0].length,
      mask: '[redacted:labeled-kv]'
    })
  }
  return replaceMergedSpans(input, spans)
}
