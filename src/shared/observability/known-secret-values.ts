/**
 * Exact secret values this process handed to a program (API keys put into a bot's or a
 * `orca keys run` child's environment). Log redaction and bot-output scrubbing replace any copy of
 * one with `[redacted]`, since a program that holds a key can print it. In memory only; values
 * shorter than 8 characters are not kept, as replacing them would mangle ordinary text.
 */
/** Exported so whatever saves such a value can refuse a shorter one, which would go unscrubbed. */
export const KNOWN_SECRET_MIN_LENGTH = 8
const MAX_VALUES = 256
const values = new Set<string>()
let sorted: string[] = []

export function rememberKnownSecretValue(value: string): void {
  if (value.length < KNOWN_SECRET_MIN_LENGTH || values.has(value)) {
    return
  }
  values.add(value)
  if (values.size > MAX_VALUES) {
    const oldest = values.values().next().value
    if (oldest !== undefined) {
      values.delete(oldest)
    }
  }
  // Longest first so a value inside another leaves no part behind.
  sorted = [...values].sort((a, b) => b.length - a.length)
}

export function knownSecretValues(): readonly string[] {
  return sorted
}

type Span = { start: number; end: number; tag: string | null }

/**
 * Replaces every copy of a known value with `valueMark` (`[redacted]` unless given). A `tokens`
 * match (a provider key shape) that overlaps one is replaced whole under its own tag, so neither
 * the rest of that token nor a part of the value past the token's end stays visible.
 */
export function redactKnownSecretValues(
  text: string,
  tokens: readonly { tag: string; re: RegExp }[] = [],
  valueMark = '[redacted]'
): string {
  if (sorted.length === 0 || typeof text !== 'string' || text.length === 0) {
    return text
  }
  const spans: Span[] = []
  for (const value of sorted) {
    for (let at = text.indexOf(value); at !== -1; at = text.indexOf(value, at + 1)) {
      spans.push({ start: at, end: at + value.length, tag: null })
    }
  }
  if (spans.length === 0) {
    return text
  }
  const values = spans.length
  for (const { tag, re } of tokens) {
    for (const match of text.matchAll(re)) {
      const start = match.index
      const end = start + match[0].length
      if (spans.slice(0, values).some((span) => start < span.end && end > span.start)) {
        spans.push({ start, end, tag })
      }
    }
  }
  return replaceSpans(text, spans, valueMark)
}

/** Overlapping spans become one; the first tag among them names it. */
function replaceSpans(text: string, spans: Span[], valueMark: string): string {
  spans.sort((a, b) => a.start - b.start)
  let out = ''
  let at = 0
  for (let i = 0; i < spans.length;) {
    const { start } = spans[i]
    let { end, tag } = spans[i]
    for (i++; i < spans.length && spans[i].start < end; i++) {
      end = Math.max(end, spans[i].end)
      tag ??= spans[i].tag
    }
    out += `${text.slice(at, start)}${tag ? `[redacted:${tag}]` : valueMark}`
    at = end
  }
  return out + text.slice(at)
}

/** Tests only. */
export function forgetKnownSecretValuesForTest(): void {
  values.clear()
  sorted = []
}
