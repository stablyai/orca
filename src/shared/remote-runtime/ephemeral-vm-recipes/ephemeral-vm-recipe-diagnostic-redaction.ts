import {
  findUrlCredentialSpans,
  stripCredentialsFromMessage
} from '../../git/remotes/git-remote-error'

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
