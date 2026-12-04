/**
 * Redacting by span: find every place a secret sits in the original text first, then replace them
 * all in one pass. Replacing secrets one after another goes wrong when two copies overlap: the
 * first replacement cuts the second, and the part of it past the cut stays visible.
 */
export type RedactionSpan = { start: number; end: number; tag: string | null }

/** Every copy of each value, overlapping copies included, as untagged spans (of a string or bytes). */
export function spansOfCopies<T extends { length: number }>(
  text: { indexOf(value: NoInfer<T>, from: number): number },
  values: readonly T[]
): RedactionSpan[] {
  const spans: RedactionSpan[] = []
  for (const value of values) {
    if (value.length === 0) {
      continue
    }
    for (let at = text.indexOf(value, 0); at !== -1; at = text.indexOf(value, at + 1)) {
      spans.push({ start: at, end: at + value.length, tag: null })
    }
  }
  return spans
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
