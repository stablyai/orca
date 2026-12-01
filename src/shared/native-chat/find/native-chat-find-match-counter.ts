import { buildLocaleLowercaseIndex } from '../../locale-lowercase-index'

let foldBytesObserver: ((bytes: number) => void) | null = null
export function setNativeChatFindFoldObserver(observer: ((bytes: number) => void) | null): void {
  foldBytesObserver = observer
}

/** Linear ASCII space trim without regex backtracking on long internal space runs. */
export function trimAsciiSpaces(text: string): string {
  let start = 0
  let end = text.length
  while (start < end && text.charCodeAt(start) === 0x20) {
    start += 1
  }
  while (end > start && text.charCodeAt(end - 1) === 0x20) {
    end -= 1
  }
  return start === 0 && end === text.length ? text : text.slice(start, end)
}

export function trimTrailingAsciiSpaces(text: string): string {
  let end = text.length
  while (end > 0 && text.charCodeAt(end - 1) === 0x20) {
    end -= 1
  }
  return end === text.length ? text : text.slice(0, end)
}

export function foldFindText(text: string): string {
  foldBytesObserver?.(text.length)
  if (!/[\u0080-\uffff]/.test(text)) {
    return text.toLocaleLowerCase()
  }
  let normalized = ''
  for (const char of text) {
    normalized += char.toLocaleLowerCase()
  }
  return normalized
}

export const foldNativeChatFindQuery = (query: string): string =>
  buildLocaleLowercaseIndex(query).text

/** Counts non-overlapping matches across `carry + foldFindText(text)` in O(text.length). */
export function countStepFolded(
  carry: string,
  text: string,
  foldedQuery: string
): { count: number; carry: string } {
  if (!foldedQuery || !text) {
    return { count: 0, carry }
  }
  const overlap = foldedQuery.length - 1
  const folded = foldFindText(text)
  const combined = carry ? carry + folded : folded
  let count = 0
  let lastEnd = 0
  for (
    let at = combined.indexOf(foldedQuery);
    at !== -1;
    at = combined.indexOf(foldedQuery, at + foldedQuery.length)
  ) {
    count += 1
    lastEnd = at + foldedQuery.length
  }
  return {
    count,
    carry: overlap > 0 ? combined.slice(Math.max(lastEnd, combined.length - overlap)) : ''
  }
}

/** Counts non-overlapping occurrences across joined parts while keeping UTF-16 surrogate pairs intact. */
export function countNativeChatFindMatches(text: string, foldedQuery: string): number {
  if (!foldedQuery || !text) {
    return 0
  }
  let total = 0
  let carry = ''
  let offset = 0
  while (offset < text.length) {
    let end = Math.min(text.length, offset + 4096)
    if (
      end < text.length &&
      text.charCodeAt(end - 1) >= 0xd800 &&
      text.charCodeAt(end - 1) <= 0xdbff
    ) {
      end = end - 1 > offset ? end - 1 : Math.min(text.length, end + 1)
    }
    const step = countStepFolded(carry, text.slice(offset, end), foldedQuery)
    total += step.count
    carry = step.carry
    offset = end
  }
  return total
}

export const nativeChatFindSourceMayMatch = (source: string, foldedQuery: string): boolean =>
  foldFindText(source).includes(foldedQuery) ||
  source.includes('&') ||
  source.includes('\\') ||
  source.includes('](bot:') ||
  source.includes('](bot-chat:')

export function scoreFindChunkStep(
  prevCarry: string,
  prevEndsPlain: boolean,
  lead: string,
  segments: readonly string[],
  startsPlain: boolean,
  endsPlain: boolean,
  foldedQuery: string
): { count: number; carry: string; endsPlain: boolean; changed: boolean } {
  if (!segments.length) {
    if (!lead) {
      return { count: 0, carry: prevCarry, endsPlain: prevEndsPlain, changed: false }
    }
    const s = countStepFolded(prevEndsPlain ? prevCarry : '', lead, foldedQuery)
    return { count: s.count, carry: s.carry, endsPlain: true, changed: true }
  }
  let count =
    !startsPlain && lead
      ? countStepFolded(prevEndsPlain ? prevCarry : '', lead, foldedQuery).count
      : 0
  const first = countStepFolded(
    prevEndsPlain && startsPlain ? prevCarry : '',
    startsPlain ? lead + segments[0]! : segments[0]!,
    foldedQuery
  )
  count += first.count
  let carry = first.carry
  for (let i = 1; i < segments.length; i++) {
    const s = countStepFolded('', segments[i]!, foldedQuery)
    count += s.count
    carry = s.carry
  }
  return { count, carry: endsPlain ? carry : '', endsPlain, changed: true }
}
