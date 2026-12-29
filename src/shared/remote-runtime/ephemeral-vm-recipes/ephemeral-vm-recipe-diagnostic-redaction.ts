import { stripCredentialsFromMessage } from '../../git/remotes/git-remote-error'

const SENSITIVE_JSON_KEY_PREFIX = String.raw`("(?:pairingCode|deviceToken|publicKeyB64|token|secret|password|apiKey|accessToken|identityFile|identityAgent|proxyCommand)"\s*:\s*)`

// Why: the escape-aware match covers values with escaped quotes; the first-quote match still runs
// so truncated chunks and raw paths like "C:\keys\" never redact less. Overlapping spans merge.
const SENSITIVE_JSON_VALUE_PATTERNS = [
  new RegExp(SENSITIVE_JSON_KEY_PREFIX + String.raw`"(?:\\[\s\S]|[^"\\])*"`, 'gi'),
  new RegExp(SENSITIVE_JSON_KEY_PREFIX + String.raw`"[^"]*"`, 'gi')
]

function redactSensitiveJsonValues(text: string): string {
  const valueSpans: { start: number; end: number }[] = []
  for (const pattern of SENSITIVE_JSON_VALUE_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const [matched, keyPrefix = ''] = match
      valueSpans.push({ start: match.index + keyPrefix.length, end: match.index + matched.length })
    }
  }
  return redactSpans(text, valueSpans, '"[redacted]"')
}

function redactSpans(
  text: string,
  valueSpans: { start: number; end: number }[],
  replacement: string
): string {
  valueSpans.sort((left, right) => left.start - right.start)
  let redacted = ''
  let cursor = 0
  for (const span of valueSpans) {
    if (span.end <= cursor) {
      continue
    }
    if (span.start >= cursor) {
      redacted += text.slice(cursor, span.start) + replacement
    }
    cursor = span.end
  }
  return redacted + text.slice(cursor)
}

function redactKnownValues(text: string, secrets: readonly string[]): string {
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
        return '[Recipe diagnostic withheld because it may contain a whitespace-only secret.]'
      }
      continue
    }
    literals.add(secret)
    literals.add(trimmed)
    literals.add(escaped)
    literals.add(JSON.stringify(trimmed).slice(1, -1))
  }
  const spans: { start: number; end: number }[] = []
  for (const literal of literals) {
    for (
      let start = text.indexOf(literal);
      start !== -1;
      start = text.indexOf(literal, start + 1)
    ) {
      spans.push({ start, end: start + literal.length })
    }
  }
  return redactSpans(text, spans, '[redacted]')
}

// Kept apart from the result diagnostics so browser bundles can redact without the pairing codec.
export function redactEphemeralVmRecipeDiagnosticText(
  text: string,
  secrets: readonly string[] = []
): string {
  if (!text) {
    return text
  }
  return redactSensitiveJsonValues(
    stripCredentialsFromMessage(secrets.length ? redactKnownValues(text, secrets) : text).replace(
      /orca:\/\/pair\?code=[A-Za-z0-9_-]+/g,
      'orca://pair?code=[redacted]'
    )
  )
}
