// Shorter values match only as whole tokens, so a PIN can't erase parts of ordinary words.
const WHOLE_TOKEN_BELOW_LENGTH = 6
// Shorter answers ("a", "1", "ok") are ordinary words and too few to guard; a 4-digit PIN still counts.
const REMEMBER_FROM_LENGTH = 4

type KnownSecret = { value: string; name: string; table: Int32Array }

// Kept for the process lifetime: a provided value can stay usable from the vault, so no count
// evicts it. Growth is bounded by values a person typed in.
let known: KnownSecret[] = []

/** A stretch of text to replace with `mask`. */
export type RedactionSpan = { start: number; end: number; mask: string }

/** `table[i]`: length of the longest proper prefix of `value` that ends at `value[i]`. */
export function secretPrefixTable(value: string): Int32Array {
  const table = new Int32Array(value.length)
  for (let i = 1, k = 0; i < value.length; i += 1) {
    while (k > 0 && value[i] !== value[k]) {
      k = table[k - 1]!
    }
    if (value[i] === value[k]) {
      k += 1
    }
    table[i] = k
  }
  return table
}

/** Start of every occurrence of `value` in `text`, overlapping ones included, in linear time. */
function occurrences(text: string, value: string, table: Int32Array): number[] {
  const starts: number[] = []
  for (let i = 0, matched = 0; value.length > 0 && i < text.length; i += 1) {
    while (matched > 0 && text[i] !== value[matched]) {
      matched = table[matched - 1]!
    }
    if (text[i] === value[matched]) {
      matched += 1
    }
    if (matched === value.length) {
      starts.push(i + 1 - value.length)
      matched = table[matched - 1]!
    }
  }
  return starts
}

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

/** Characters a standalone Bearer token may hold; a fallback run avoids them so no later pass swaps it for a mask. */
export const BEARER_TOKEN_CHARS = '[A-Za-z0-9._~+/=-]'
const BEARER_TOKEN_CHAR = new RegExp(BEARER_TOKEN_CHARS)

// A run of a character no value has can never join the text around it to rebuild one.
function absentCharacterRun(values: readonly string[]): string {
  let code = '*'.charCodeAt(0)
  while (
    BEARER_TOKEN_CHAR.test(String.fromCharCode(code)) ||
    values.some((value) => value.includes(String.fromCharCode(code)))
  ) {
    code += 1
  }
  return String.fromCharCode(code).repeat(3)
}

/** `[redacted:NAME]`, or a run of a character `value` lacks when that mask could rebuild it. */
export function overlapSafeSecretMask(name: string, value: string): string {
  const labeled = `[redacted:${name}]`
  return maskOverlapsValue(labeled, value) ? absentCharacterRun([value]) : labeled
}

/** True once any value is remembered; until then masks need no check against known values. */
export function hasKnownSecrets(): boolean {
  return known.length > 0
}

/** Remembers `value` so redaction replaces it with `[redacted:NAME]`. */
export function rememberKnownSecret(name: string, value: string): void {
  if (value.length < REMEMBER_FROM_LENGTH) {
    return
  }
  known = [
    ...known.filter((entry) => entry.value !== value),
    { value, name, table: secretPrefixTable(value) }
  ]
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
  const spans: RedactionSpan[] = []
  for (const { value, name, table } of known) {
    const whole = value.length < WHOLE_TOKEN_BELOW_LENGTH
    const mask = overlapSafeSecretMask(name, value)
    // Masks are ordered and disjoint and starts ascend, so one cursor finds the only candidate mask.
    let last = -1
    // Overlapping occurrences each get a span; the merge covers their union.
    for (const at of occurrences(text, value, table)) {
      const end = at + value.length
      while (last + 1 < masks.length && masks[last + 1]![0]! <= at) {
        last += 1
      }
      // Only an occurrence wholly inside a mask is the mask's own text; one crossing its edge is real.
      const insideMask = last >= 0 && end <= masks[last]![1]!
      if ((!whole || (!isWordChar(text, at - 1) && !isWordChar(text, end))) && !insideMask) {
        spans.push({ start: at, end, mask })
      }
    }
  }
  return spans
}

const LABELED_MASK = /^\[redacted(?::[^\]\s[]*)?\]$/

// A labeled mask may hold a value whole (repeat passes skip it); a value crossing any mask's edge
// would be rebuilt from the text beside it. Each value is scanned once over the whole output.
function groupsRebuildingKnownValues(
  out: string,
  at: readonly number[],
  groups: readonly RedactionSpan[]
): Set<RedactionSpan> {
  const unsafe = new Set<RedactionSpan>()
  for (const { value, table } of known) {
    for (const start of occurrences(out, value, table)) {
      const end = start + value.length
      // Masks are placed in order without overlap, so walk back from the last one starting before `end`.
      let low = 0
      let high = at.length
      while (low < high) {
        const mid = (low + high) >> 1
        if (at[mid]! < end) {
          low = mid + 1
        } else {
          high = mid
        }
      }
      for (let i = low - 1; i >= 0; i -= 1) {
        const group = groups[i]!
        const maskEnd = at[i]! + group.mask.length
        if (maskEnd <= start) {
          break
        }
        if (!(LABELED_MASK.test(group.mask) && start >= at[i]! && end <= maskEnd)) {
          unsafe.add(group)
        }
      }
    }
  }
  return unsafe
}

function placeMasks(text: string, groups: readonly RedactionSpan[]): { out: string; at: number[] } {
  const parts: string[] = []
  const at: number[] = []
  let length = 0
  let copiedThrough = 0
  for (const group of groups) {
    const before = text.slice(copiedThrough, group.start)
    at.push(length + before.length)
    parts.push(before, group.mask)
    length += before.length + group.mask.length
    copiedThrough = group.end
  }
  parts.push(text.slice(copiedThrough))
  return { out: parts.join(''), at }
}

/**
 * Replaces the union of `spans`; each overlapping group takes its longest span's mask (earliest on
 * ties), or a plain run when that mask would rebuild a known value from the text beside it.
 */
export function replaceMergedSpans(text: string, spans: readonly RedactionSpan[]): string {
  if (spans.length === 0) {
    return text
  }
  const ordered = spans
    .map((span, order) => ({ ...span, order }))
    .sort((a, b) => a.start - b.start || a.order - b.order)
  const groups: RedactionSpan[] = []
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
    groups.push({ start: first.start, end, mask: best.mask })
  }
  const placed = placeMasks(text, groups)
  // Swapping a mask for a run only removes matches, so one check of the first layout suffices.
  const unsafe = groupsRebuildingKnownValues(placed.out, placed.at, groups)
  if (unsafe.size === 0) {
    return placed.out
  }
  const run = absentCharacterRun(known.map(({ value }) => value))
  return placeMasks(
    text,
    groups.map((group) => (unsafe.has(group) ? { ...group, mask: run } : group))
  ).out
}
