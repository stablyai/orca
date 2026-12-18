// Shorter values match only as whole tokens, so a PIN can't erase parts of ordinary words.
const WHOLE_TOKEN_BELOW_LENGTH = 6

type KnownSecret = { value: string; name: string }

// Kept for the process lifetime: a provided value can stay usable from the vault, so no count
// evicts it. Growth is bounded by values a person typed in.
let known: KnownSecret[] = []

/** A stretch of text to replace with `mask`. */
export type RedactionSpan = { start: number; end: number; mask: string }

/** True when `value` could appear across or inside `mask` once the mask is placed in text. */
function maskOverlapsValue(mask: string, value: string): boolean {
  if (mask.includes(value) || value.includes(mask)) {
    return true
  }
  for (let length = 1; length < Math.min(mask.length, value.length); length += 1) {
    if (mask.endsWith(value.slice(0, length)) || mask.startsWith(value.slice(-length))) {
      return true
    }
  }
  return false
}

/** `[redacted:NAME]`, or a run of a character `value` lacks when that mask could rebuild it. */
export function overlapSafeSecretMask(name: string, value: string): string {
  const labeled = `[redacted:${name}]`
  if (!maskOverlapsValue(labeled, value)) {
    return labeled
  }
  // A mask of a character the value lacks can never join the text around it to rebuild the value.
  let code = '*'.charCodeAt(0)
  while (value.includes(String.fromCharCode(code))) {
    code += 1
  }
  return String.fromCharCode(code).repeat(3)
}

/** Remembers `value` so redaction replaces it with `[redacted:NAME]`. */
export function rememberKnownSecret(name: string, value: string): void {
  if (value.length === 0) {
    return
  }
  known = [...known.filter((entry) => entry.value !== value), { value, name }]
}

const EXISTING_MASK = /\[redacted(?::([^\]\s[]*))?\]/g

function isWordChar(text: string, index: number): boolean {
  return index >= 0 && index < text.length && /[A-Za-z0-9_]/.test(text[index]!)
}

/** Where each remembered value occurs in `text`; overlapping spans are left for the caller to merge. */
export function findKnownSecretSpans(
  text: string,
  builtInTags: ReadonlySet<string>
): RedactionSpan[] {
  if (known.length === 0) {
    return []
  }
  // Earlier passes' masks stay whole, so a repeat pass leaves the text unchanged; look-alikes don't.
  const masks = [...text.matchAll(EXISTING_MASK)]
    .filter(
      ([, tag]) =>
        tag === undefined || builtInTags.has(tag) || known.some(({ name }) => name === tag)
    )
    .map((m) => [m.index, m.index + m[0].length])
  // Only an occurrence wholly inside a mask is the mask's own text; one crossing its edge is real.
  const insideMask = (start: number, end: number): boolean =>
    masks.some(([from, to]) => start >= from! && end <= to!)
  const spans: RedactionSpan[] = []
  for (const { value, name } of known) {
    const whole = value.length < WHOLE_TOKEN_BELOW_LENGTH
    const mask = overlapSafeSecretMask(name, value)
    // Overlapping occurrences each get a span; the merge covers their union.
    for (let at = text.indexOf(value); at !== -1; at = text.indexOf(value, at + 1)) {
      const end = at + value.length
      if (
        (!whole || (!isWordChar(text, at - 1) && !isWordChar(text, end))) &&
        !insideMask(at, end)
      ) {
        spans.push({ start: at, end, mask })
      }
    }
  }
  return spans
}

/** Replaces the union of `spans`; each overlapping group takes its longest span's mask (earliest on ties). */
export function replaceMergedSpans(text: string, spans: readonly RedactionSpan[]): string {
  if (spans.length === 0) {
    return text
  }
  const ordered = spans
    .map((span, order) => ({ ...span, order }))
    .sort((a, b) => a.start - b.start || a.order - b.order)
  const parts: string[] = []
  let copiedThrough = 0
  let index = 0
  while (index < ordered.length) {
    const first = ordered[index]!
    let end = first.end
    let best = first
    index += 1
    while (index < ordered.length && ordered[index]!.start < end) {
      const next = ordered[index]!
      end = Math.max(end, next.end)
      const longer = next.end - next.start - (best.end - best.start)
      if (longer > 0 || (longer === 0 && next.order < best.order)) {
        best = next
      }
      index += 1
    }
    parts.push(text.slice(copiedThrough, first.start), best.mask)
    copiedThrough = end
  }
  parts.push(text.slice(copiedThrough))
  return parts.join('')
}
