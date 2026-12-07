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

function addCandidate(out: Set<string>, value: unknown, minLength = 1): void {
  if (typeof value !== 'string') {
    return
  }
  const trimmed = value.trim()
  if (trimmed.length >= minLength && trimmed.length <= 4096) {
    out.add(trimmed)
  }
}

function parseDoubleQuotedValue(raw: string): { decoded: string; literal: string } | null {
  let out = ''
  for (let i = 1; i < raw.length; i += 1) {
    const ch = raw[i]!
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1]!
      if (next === 'n') {
        out += '\n'
      } else if (next === 'r') {
        out += '\r'
      } else if (next === 't') {
        out += '\t'
      } else {
        out += next
      }
      i += 1
      continue
    }
    if (ch === '"') {
      return { decoded: out, literal: raw.slice(1, i) }
    }
    out += ch
  }
  return null
}

function parseSingleQuotedValue(raw: string): string | null {
  let out = ''
  for (let i = 1; i < raw.length; i += 1) {
    const ch = raw[i]!
    if (ch === "'") {
      if (raw[i + 1] === "'") {
        out += "'"
        i += 1
        continue
      }
      return out
    }
    out += ch
  }
  return null
}

function extractKeyValueSecrets(rawValue: string): string[] {
  const trimmed = rawValue.trim()
  if (!trimmed || trimmed.startsWith('#')) {
    return []
  }
  if (trimmed.startsWith('"')) {
    const parsed = parseDoubleQuotedValue(trimmed)
    if (!parsed) {
      return []
    }
    return [...new Set([parsed.decoded, parsed.literal].filter(Boolean))]
  }
  if (trimmed.startsWith("'")) {
    const parsed = parseSingleQuotedValue(trimmed)
    return parsed ? [parsed] : []
  }
  const withoutYamlComment = trimmed.replace(/\s+#.*$/, '').trim()
  const withoutTomlComment = trimmed.replace(/#.*$/, '').trim()
  const results = new Set<string>()
  if (withoutYamlComment) {
    results.add(withoutYamlComment)
  }
  if (withoutTomlComment) {
    results.add(withoutTomlComment)
  }
  return [...results]
}

function walkJson(value: unknown, out: Set<string>, parentKey?: string): void {
  if (typeof value === 'string') {
    if (parentKey && SECRET_KEY_PATTERN.test(parentKey)) {
      addCandidate(out, value, 1)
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
    const match = /^\s*([A-Za-z0-9_.-]+)\s*[:=]\s*(.*)$/.exec(line)
    if (match && SECRET_KEY_PATTERN.test(match[1] ?? '')) {
      for (const secret of extractKeyValueSecrets(match[2] ?? '')) {
        addCandidate(out, secret, 1)
      }
    }
  }

  // 3. Well-known token prefixes anywhere (including inside SQLite files like sentry/cli.db or gcloud credentials.db)
  for (const pattern of KNOWN_TOKEN_VALUE_PATTERNS) {
    pattern.lastIndex = 0
    for (const match of text.matchAll(pattern)) {
      addCandidate(out, match[0], KNOWN_SECRET_MIN_LENGTH)
    }
  }

  return [...out]
}
