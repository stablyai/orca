import { stripCredentialsFromMessage } from '../../git/remotes/git-remote-error'

// Why: strip `user:password@` on any scheme, but a lone `user@` only on HTTP(S).
const URL_USERPASS_PATTERN = /(?:[^\s/@:?#]+:[^\s/?#]+|[^\s/?#:"<>]*:[^\s/?#"<>]*)@/y
const HTTPS_TOKEN_URL_PATTERN = /(https?:\/\/)(?:[^\s/?#"<>]+|[^\s/@:?#]+)@/gi

const SENSITIVE_JSON_KEY_PREFIX = String.raw`("(?:pairingCode|deviceToken|publicKeyB64|token|secret|password|apiKey|accessToken|identityFile|identityAgent|proxyCommand)"\s*:\s*)`

// Why: the escape-aware match covers values with escaped quotes; the first-quote match still runs
// so truncated chunks and raw paths like "C:\keys\" never redact less. Overlapping spans merge.
const SENSITIVE_JSON_VALUE_PATTERNS = [
  new RegExp(SENSITIVE_JSON_KEY_PREFIX + String.raw`"(?:\\[\s\S]|[^"\\])*"`, 'gi'),
  new RegExp(SENSITIVE_JSON_KEY_PREFIX + String.raw`"[^"]*"`, 'gi')
]
const PAIR_CODE_PATTERN = /orca:\/\/pair\?code=[A-Za-z0-9_-]+/g
const WHITESPACE_SECRET_WITHHELD =
  '[Recipe diagnostic withheld because it may contain a whitespace-only secret.]'

type RedactionSpan = { start: number; end: number; replacement: string }

function collectSensitiveJsonSpans(text: string): RedactionSpan[] {
  const valueSpans: RedactionSpan[] = []
  for (const pattern of SENSITIVE_JSON_VALUE_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const [matched, keyPrefix = ''] = match
      valueSpans.push({
        start: match.index + keyPrefix.length,
        end: match.index + matched.length,
        replacement: '"[redacted]"'
      })
    }
  }
  return valueSpans
}

function collectKnownValueSpans(
  text: string,
  secrets: readonly string[]
): RedactionSpan[] | typeof WHITESPACE_SECRET_WITHHELD {
  const literals = new Set<string>()
  for (const secret of secrets) {
    if (!secret) {
      continue
    }
    const trimmed = secret.trim()
    const escaped = JSON.stringify(secret).slice(1, -1)
    if (!trimmed) {
      // Separators cannot be distinguished from an echoed whitespace-only secret.
      if (text.includes(secret) || text.includes(escaped)) {
        return WHITESPACE_SECRET_WITHHELD
      }
      continue
    }
    literals.add(secret)
    literals.add(trimmed)
    literals.add(escaped)
    literals.add(JSON.stringify(trimmed).slice(1, -1))
  }
  const spans: RedactionSpan[] = []
  for (const literal of literals) {
    for (
      let start = text.indexOf(literal);
      start !== -1;
      start = text.indexOf(literal, start + 1)
    ) {
      spans.push({ start, end: start + literal.length, replacement: '[redacted]' })
    }
  }
  return spans
}

function redactSpans(text: string, valueSpans: RedactionSpan[]): string {
  valueSpans.sort((left, right) => left.start - right.start || left.end - right.end)
  const merged: RedactionSpan[] = []
  for (const span of valueSpans) {
    const previous = merged.at(-1)
    if (!previous || span.start >= previous.end) {
      merged.push({ ...span })
      continue
    }
    previous.end = Math.max(previous.end, span.end)
    if (previous.replacement !== span.replacement) {
      previous.replacement = '[redacted]'
    }
  }
  let redacted = ''
  let cursor = 0
  for (const span of merged) {
    if (span.end <= cursor) {
      continue
    }
    if (span.start >= cursor) {
      redacted += text.slice(cursor, span.start) + span.replacement
    }
    cursor = span.end
  }
  return redacted + text.slice(cursor)
}

function originalIndexAfterRemovals(
  redactedIndex: number,
  removed: readonly { start: number; end: number }[]
): number {
  let original = redactedIndex
  for (const span of removed) {
    if (span.start > original) {
      break
    }
    original += span.end - span.start
  }
  return original
}

function stripSpans(message: string, spans: readonly { start: number; end: number }[]): string {
  if (spans.length === 0) {
    return message
  }
  let retainedStart = 0
  let stripped = ''
  for (const span of spans) {
    stripped += message.slice(retainedStart, span.start)
    retainedStart = span.end
  }
  return stripped + message.slice(retainedStart)
}

function hasUrlSchemeBefore(message: string, separator: number): boolean {
  for (let index = separator - 1; index >= 0; index--) {
    const code = message.charCodeAt(index)
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
      return true
    }
    if ((code < 48 || code > 57) && code !== 43 && code !== 45 && code !== 46) {
      return false
    }
  }
  return false
}

function findUrlCredentialSpans(message: string): { start: number; end: number }[] {
  const passwordSpans: { start: number; end: number }[] = []
  for (
    let separator = message.indexOf('://');
    separator !== -1;
    separator = message.indexOf('://', separator + 3)
  ) {
    if (!hasUrlSchemeBefore(message, separator)) {
      continue
    }
    const authorityStart = separator + 3
    URL_USERPASS_PATTERN.lastIndex = authorityStart
    const credentials = URL_USERPASS_PATTERN.exec(message)
    if (credentials) {
      passwordSpans.push({ start: authorityStart, end: authorityStart + credentials[0].length })
    }
  }
  const withoutPasswords = stripSpans(message, passwordSpans)
  const tokenSpans: { start: number; end: number }[] = []
  for (const match of withoutPasswords.matchAll(HTTPS_TOKEN_URL_PATTERN)) {
    const scheme = match[1] ?? ''
    // Why: token matches are on the password-stripped string; later tokens must not treat earlier tokens as removed.
    const start = originalIndexAfterRemovals(match.index + scheme.length, passwordSpans)
    const end = originalIndexAfterRemovals(match.index + match[0].length, passwordSpans)
    tokenSpans.push({ start, end })
  }
  return [...passwordSpans, ...tokenSpans]
}

function redactCredentialControls(text: string): string {
  const stripped = stripCredentialsFromMessage(text).replace(
    PAIR_CODE_PATTERN,
    'orca://pair?code=[redacted]'
  )
  return redactSpans(stripped, collectSensitiveJsonSpans(stripped))
}

// Kept apart from the result diagnostics so browser bundles can redact without the pairing codec.
export function redactEphemeralVmRecipeDiagnosticText(
  text: string,
  secrets: readonly string[] = []
): string {
  if (!text) {
    return text
  }
  if (!secrets.length) {
    return redactCredentialControls(text)
  }
  const known = collectKnownValueSpans(text, secrets)
  if (known === WHITESPACE_SECRET_WITHHELD) {
    return known
  }
  return redactSpans(text, [
    ...known,
    ...findUrlCredentialSpans(text).map((span) => ({ ...span, replacement: '' })),
    ...[...text.matchAll(PAIR_CODE_PATTERN)].map((match) => ({
      start: match.index,
      end: match.index + match[0].length,
      replacement: 'orca://pair?code=[redacted]'
    })),
    ...collectSensitiveJsonSpans(text)
  ])
}
