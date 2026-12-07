import { KNOWN_SECRET_MIN_LENGTH } from '../observability/known-secret-values'

const SECRET_KEY_PATTERN =
  /(token|secret|password|passwd|api[_-]?key|auth|credential|private[_-]?key|session|cookie|client[_-]?secret|access[_-]?key|refresh)/i

const KNOWN_TOKEN_VALUE_PATTERNS = [
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{12,}\b/g,
  /\bsntry(?:s|u)_[A-Za-z0-9_+/=-]{16,}\b/g,
  /\bya29\.[A-Za-z0-9._-]{20,}\b/g,
  /\b1\/\/[A-Za-z0-9._-]{20,}\b/g,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  /\bSK[0-9a-f]{32}\b/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g
]

function addCandidate(out: Set<string>, value: unknown): void {
  if (typeof value !== 'string') {
    return
  }
  const trimmed = value.trim()
  if (trimmed.length >= KNOWN_SECRET_MIN_LENGTH && trimmed.length <= 4096) {
    out.add(trimmed)
  }
}

function walkJson(value: unknown, out: Set<string>, parentKey?: string): void {
  if (typeof value === 'string') {
    if (parentKey && SECRET_KEY_PATTERN.test(parentKey)) {
      addCandidate(out, value)
    }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      walkJson(item, out, parentKey)
    }
    return
  }
  if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      walkJson(entry, out, key)
    }
  }
}

/**
 * Extracts raw secret values from credential files (JSON, YAML, TOML, INI, or SQLite UTF-8 runs)
 * so Orca can register them with `rememberKnownSecretValue` and scrub them from CLI output.
 */
export function extractSecretsFromCredentialBytes(bytes: Buffer): string[] {
  const out = new Set<string>()
  const text = bytes.toString('utf8')

  // 1. JSON files (AWS SSO cache, Twilio config.json, Google ADC)
  if (text.trimStart().startsWith('{') || text.trimStart().startsWith('[')) {
    try {
      walkJson(JSON.parse(text), out)
    } catch {
      // Not valid JSON; fall through to line/pattern scanning.
    }
  }

  // 2. Key-value lines (INI/YAML/TOML: gh hosts.yml, aws credentials, stripe config.toml)
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z0-9_.-]+)\s*[:=]\s*["']?([^"'\r\n#]+?)["']?\s*$/.exec(line)
    if (match && SECRET_KEY_PATTERN.test(match[1] ?? '')) {
      addCandidate(out, match[2])
    }
  }

  // 3. Well-known token prefixes anywhere (including inside SQLite files like sentry/cli.db or gcloud credentials.db)
  for (const pattern of KNOWN_TOKEN_VALUE_PATTERNS) {
    pattern.lastIndex = 0
    for (const match of text.matchAll(pattern)) {
      addCandidate(out, match[0])
    }
  }

  return [...out]
}
