/**
 * Redacting by span: find every place a secret sits in the original text first, then replace them
 * all in one pass. Replacing secrets one after another goes wrong when two copies overlap: the
 * first replacement cuts the second, and the part of it past the cut stays visible.
 */
export type RedactionSpan = { start: number; end: number; tag: string | null }

/** Bytes that can be searched for other bytes, as a Buffer can. */
type SearchableBytes = Uint8Array & { indexOf(value: Uint8Array, from: number): number }

/**
 * Every copy of each value as untagged spans (of a string or bytes). Copies of one value that
 * overlap come back as one span, so a value that overlaps itself (`aaaaaaaa`) in a long run of one
 * character costs one span, not one per position. The hex digits of a `%xx` escape match in either
 * case: an API may echo a key as `%2f` where `encodeURIComponent` writes `%2F`.
 */
export function spansOfCopies(text: string, values: readonly string[]): RedactionSpan[]
export function spansOfCopies(text: SearchableBytes, values: readonly Uint8Array[]): RedactionSpan[]
export function spansOfCopies(
  text: string | SearchableBytes,
  values: readonly (string | Uint8Array)[]
): RedactionSpan[] {
  if (typeof text === 'string') {
    const strings = values.filter((value) => typeof value === 'string')
    const spans = exactCopies(strings, (value, from) => text.indexOf(value, from))
    const folded = stringWithUpperCaseEscapes(text)
    if (folded !== text) {
      // Same length, so a span found in the folded text is the same span of the original. The exact
      // search above still runs: a value starting with hex digits right after a `%` only matches there.
      const foldedValues = strings.map(stringWithUpperCaseEscapes)
      spans.push(...exactCopies(foldedValues, (value, from) => folded.indexOf(value, from)))
    }
    return spans
  }
  const byteValues = values.filter((value) => typeof value !== 'string')
  const spans = exactCopies(byteValues, (value, from) => text.indexOf(value, from))
  const folded = bytesWithUpperCaseEscapes(text)
  if (folded !== text && searchesLike(folded, text)) {
    const foldedValues = byteValues.map(bytesWithUpperCaseEscapes)
    spans.push(...exactCopies(foldedValues, (value, from) => folded.indexOf(value, from)))
  }
  return spans
}

function exactCopies<V extends { length: number }>(
  values: readonly V[],
  indexOf: (value: V, from: number) => number
): RedactionSpan[] {
  const spans: RedactionSpan[] = []
  for (const value of values) {
    if (value.length === 0) {
      continue
    }
    let span: RedactionSpan | undefined
    for (let at = indexOf(value, 0); at !== -1; at = indexOf(value, at + 1)) {
      if (span && at < span.end) {
        span.end = at + value.length
      } else {
        span = { start: at, end: at + value.length, tag: null }
        spans.push(span)
      }
    }
  }
  return spans
}

/** A typed array's copy is of its own class (a Buffer's is a Buffer), so it searches the same way. */
function searchesLike(copy: Uint8Array, like: SearchableBytes): copy is SearchableBytes {
  return copy.constructor === like.constructor
}

const PERCENT = 0x25
const PERCENT_ESCAPE = /%[0-9a-fA-F]{2}/g

const isHexDigit = (code: number): boolean =>
  (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x46) || (code >= 0x61 && code <= 0x66)

/** The text with each `%xx` escape's hex digits upper-cased; the text itself when none is lower. */
function stringWithUpperCaseEscapes(text: string): string {
  return text.replace(PERCENT_ESCAPE, (escape) => escape.toUpperCase())
}

/** As stringWithUpperCaseEscapes, for bytes: a copy only when some escape has a lower-case digit. */
function bytesWithUpperCaseEscapes(bytes: Uint8Array): Uint8Array {
  let copy: Uint8Array | undefined
  for (let at = bytes.indexOf(PERCENT); at !== -1 && at + 2 < bytes.length;) {
    const digits = [at + 1, at + 2]
    if (!digits.every((digit) => isHexDigit(bytes[digit]!))) {
      at = bytes.indexOf(PERCENT, at + 1)
      continue
    }
    for (const digit of digits.filter((digit) => bytes[digit]! >= 0x61)) {
      // Buffer's own slice() is a view; the typed array one copies and keeps a Buffer a Buffer.
      copy ??= Uint8Array.prototype.slice.call(bytes)
      copy[digit] = bytes[digit]! - 0x20
    }
    at = bytes.indexOf(PERCENT, at + 3)
  }
  return copy ?? bytes
}

/** In order, with overlapping spans joined into one; a joined span keeps the first tag among them. */
export function mergeRedactionSpans(spans: readonly RedactionSpan[]): RedactionSpan[] {
  const sorted = [...spans].sort((a, b) => a.start - b.start)
  const merged: RedactionSpan[] = []
  for (const span of sorted) {
    const last = merged.at(-1)
    if (last && span.start < last.end) {
      last.end = Math.max(last.end, span.end)
      last.tag ??= span.tag
    } else {
      merged.push({ ...span })
    }
  }
  return merged
}

/** Replaces each merged span with `[redacted:<tag>]`, or with `mark` when it has no tag. */
export function replaceRedactionSpans(
  text: string,
  spans: readonly RedactionSpan[],
  mark: string
): string {
  let out = ''
  let at = 0
  for (const { start, end, tag } of mergeRedactionSpans(spans)) {
    out += `${text.slice(at, start)}${tag ? `[redacted:${tag}]` : mark}`
    at = end
  }
  return out + text.slice(at)
}
