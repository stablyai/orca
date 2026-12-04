import {
  mergeRedactionSpans,
  replaceRedactionSpans,
  spansOfCopies,
  type RedactionSpan
} from './redaction-spans'

/**
 * Exact secret values this process handed to a program (API keys put into a bot's or a
 * `orca keys run` child's environment). Log redaction and bot-output scrubbing replace any copy of
 * one with `[redacted]`, since a program that holds a key can print it. In memory only, and kept
 * for the whole run: a program may print a key it got hours ago. Values shorter than 8 characters
 * are not kept, as replacing them would mangle ordinary text.
 */
/** Exported so whatever saves such a value can refuse a shorter one, which would go unscrubbed. */
export const KNOWN_SECRET_MIN_LENGTH = 8
const values = new Set<string>()
let sorted: string[] = []

/**
 * The forms a program or an API may print a secret in: as saved, URL encoded, form encoded, and
 * escaped inside a JSON string (also with `/` escaped, as some encoders write it).
 */
export function secretEchoForms(value: string): string[] {
  const json = JSON.stringify(value).slice(1, -1)
  return [
    value,
    encodeURIComponent(value),
    new URLSearchParams({ k: value }).toString().slice(2),
    json,
    json.replaceAll('/', '\\/')
  ]
}

export function rememberKnownSecretValue(value: string): void {
  if (value.length < KNOWN_SECRET_MIN_LENGTH || values.has(value)) {
    return
  }
  values.add(value)
  // Longest first so a value inside another leaves no part behind.
  sorted = [...new Set([...values].flatMap(secretEchoForms))].sort((a, b) => b.length - a.length)
}

/** Every form of every value kept, longest first. */
export function knownSecretValues(): readonly string[] {
  return sorted
}

/** A credential a detector found: `span` is what it redacts, `reach` all it matched (a label too). */
export type FoundCredential = { reach: { start: number; end: number }; span: RedactionSpan }

/**
 * Replaces every copy of a known value with `valueMark` (`[redacted]` unless given). A credential
 * `findCredentials` sees in the original text that overlaps one is replaced whole with it, under
 * the credential's tag. So neither the rest of a provider token nor the rest of a credential whose
 * label or URL scheme sits inside the value stays visible once the value has been marked.
 */
export function redactKnownSecretValues(
  text: string,
  findCredentials: (text: string) => Iterable<FoundCredential> = () => [],
  valueMark = '[redacted]'
): string {
  if (sorted.length === 0 || typeof text !== 'string' || text.length === 0) {
    return text
  }
  const known = mergeRedactionSpans(spansOfCopies(text, sorted))
  if (known.length === 0) {
    return text
  }
  const spans = [...known]
  for (const { reach, span } of findCredentials(text)) {
    if (known.some((value) => reach.start < value.end && reach.end > value.start)) {
      spans.push(span)
    }
  }
  return replaceRedactionSpans(text, spans, valueMark)
}

/** Tests only. */
export function forgetKnownSecretValuesForTest(): void {
  values.clear()
  sorted = []
}
