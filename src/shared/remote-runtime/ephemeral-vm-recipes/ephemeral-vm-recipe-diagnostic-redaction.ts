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
  valueSpans.sort((left, right) => left.start - right.start)
  let redacted = ''
  let cursor = 0
  for (const span of valueSpans) {
    if (span.end <= cursor) {
      continue
    }
    if (span.start >= cursor) {
      redacted += `${text.slice(cursor, span.start)}"[redacted]"`
    }
    cursor = span.end
  }
  return redacted + text.slice(cursor)
}

// Why: the pairing parser also takes "pair/", "#code", "code=#…", extra params and URL punctuation.
// A valueless "code=" is a placeholder or already redacted; trailing punctuation stays.
const PAIRING_URL_PATTERN =
  /orca:\/\/pair\/?[?#](?!code=(?!#?[\w%+/-]))[\w.~:%+/=&?#*!$'(),;@-]*[\w%+/=-]/gi

// Kept apart from the result diagnostics so browser bundles can redact without the pairing codec.
export function redactEphemeralVmRecipeDiagnosticText(text: string): string {
  if (!text) {
    return text
  }
  return redactSensitiveJsonValues(
    stripCredentialsFromMessage(text).replace(PAIRING_URL_PATTERN, 'orca://pair?code=[redacted]')
  )
}
