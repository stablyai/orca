export const MAX_UNBROKEN_RUN = 1_024
export const MAX_CONTAINER_CHARS = 16_000
export const MAX_CONTAINER_DELIMITERS = 256
const MAX_LINK_DEST_PARENS = 32
export type LinkDestinationScan =
  | { status: 'none' }
  | { status: 'exhausted' }
  | { status: 'matched'; end: number; safeExempt: boolean; delims: number }
const INLINE_DELIMITERS = new Set([42, 95, 126, 96, 91, 93, 60, 36, 92, 38, 64])
const SAFE_URL_PREFIX = /^(?:https?:\/\/|mailto:|file:\/\/|\/|#|\.\.?\/)/i
const SAFE_DATA_IMAGE_PREFIX = /^data:image\/[a-z0-9.+-]{1,50};base64,/i
const isBase64 = (c: number): boolean =>
  (c | 32) >= 97 ? (c | 32) <= 122 : c >= 48 ? c <= 57 || c === 61 : c === 43 || c === 47
export const isInlineDelimiter = (code: number): boolean => INLINE_DELIMITERS.has(code)
export const isMarkdownWhitespace = (code: number): boolean =>
  code === 32 || code === 9 || code === 10 || code === 13

export function findClosingBacktickRun(text: string, from: number, ticks: number): number {
  for (let i = text.indexOf('`', from); i !== -1; i = text.indexOf('`', i)) {
    let end = i + 1
    while (end < text.length && text.charCodeAt(end) === 96) {
      end++
    }
    if (end - i === ticks) {
      return i
    }
    i = end
  }
  return -1
}

function skipWs(text: string, i: number, limit: number, budget: { remaining: number }): number {
  while (i <= limit && isMarkdownWhitespace(text.charCodeAt(i))) {
    if (--budget.remaining < 0) {
      return -1
    }
    i++
  }
  return i
}

function scanOptionalLinkTail(
  text: string,
  from: number,
  lastCloseParen: number,
  budget: { remaining: number }
): { end: number; delims: number } | 'exhausted' | null {
  let i = skipWs(text, from, lastCloseParen, budget)
  if (i === -1 || (i <= lastCloseParen && text.charCodeAt(i) === 41)) {
    return i === -1 ? 'exhausted' : { end: i + 1, delims: 0 }
  }
  const opener = i > from && i <= lastCloseParen ? text.charCodeAt(i) : -1
  const closer = opener === 34 ? 34 : opener === 39 ? 39 : opener === 40 ? 41 : -1
  if (closer === -1) {
    return null
  }
  const titleStart = ++i
  let delims = 0
  let escaped = false
  while (i <= lastCloseParen) {
    if (--budget.remaining < 0 || i - titleStart > MAX_UNBROKEN_RUN) {
      return budget.remaining < 0 ? 'exhausted' : null
    }
    const code = text.charCodeAt(i++)
    if (escaped) {
      escaped = false
    } else if (code === 92) {
      escaped = true
      delims++
      continue
    } else if (code === closer) {
      break
    } else if (opener === 40 && code === 40) {
      return null
    }
    delims += isInlineDelimiter(code) ? 1 : 0
  }
  i = skipWs(text, i, lastCloseParen, budget)
  return i === -1
    ? 'exhausted'
    : i <= lastCloseParen && text.charCodeAt(i) === 41
      ? { end: i + 1, delims }
      : null
}

// Validates CommonMark link destination (bare or <...>) + optional title and checks safe content.
export function scanCompleteLinkDestination(
  text: string,
  openParen: number,
  lastCloseParen: number,
  budget: { remaining: number }
): LinkDestinationScan {
  const pos = skipWs(text, openParen + 1, lastCloseParen, budget)
  if (pos === -1 || pos > lastCloseParen) {
    return { status: pos === -1 ? 'exhausted' : 'none' }
  }
  const pointed = text.charCodeAt(pos) === 60
  const destStart = pointed ? pos + 1 : pos
  const dataMatch =
    (text.charCodeAt(destStart) | 32) === 100
      ? SAFE_DATA_IMAGE_PREFIX.exec(text.slice(destStart, destStart + 70))
      : null
  if (dataMatch) {
    let i = destStart + dataMatch[0].length
    const dataStart = i
    while (i <= lastCloseParen && isBase64(text.charCodeAt(i))) {
      i++
    }
    const c = i <= lastCloseParen ? text.charCodeAt(i) : -1
    const ok = i > dataStart && (pointed ? c === 62 : c === 41 || isMarkdownWhitespace(c))
    const tail = ok
      ? scanOptionalLinkTail(text, i + (pointed ? 1 : 0), lastCloseParen, budget)
      : null
    if (tail && tail !== 'exhausted') {
      return {
        status: 'matched',
        end: tail.end,
        safeExempt: true,
        delims: (pointed ? 1 : 0) + tail.delims
      }
    }
    if (tail === 'exhausted' || (budget.remaining -= i - destStart) < 0) {
      return { status: 'exhausted' }
    }
  }
  let destEnd = -1
  let depth = 0
  let escaped = false
  let destDelims = pointed ? 1 : 0
  let destDots = 0
  let hasNonAscii = false
  for (let i = destStart; i <= lastCloseParen; i++) {
    if (--budget.remaining < 0) {
      return { status: 'exhausted' }
    }
    const code = text.charCodeAt(i)
    if ((code < 0x20 || code === 0x7f) && (pointed || !isMarkdownWhitespace(code))) {
      return { status: 'none' }
    }
    if (!pointed && isMarkdownWhitespace(code)) {
      if (depth !== 0 || i === destStart) {
        return { status: 'none' }
      }
      destEnd = i
      break
    }
    if (escaped) {
      escaped = false
    } else if (code === 92) {
      escaped = true
      destDelims++
      continue
    } else if (pointed && (code === 60 || code === 62)) {
      if (code === 60) {
        return { status: 'none' }
      }
      destEnd = i
      break
    } else if (!pointed && (code === 40 || code === 41)) {
      if (code === 40) {
        if (++depth > MAX_LINK_DEST_PARENS) {
          return { status: 'none' }
        }
        continue
      }
      if (depth === 0) {
        destEnd = i
        break
      }
      depth--
      continue
    }
    hasNonAscii ||= code > 0x7e
    destDelims += isInlineDelimiter(code) ? 1 : 0
    destDots += code === 46 ? 1 : 0
  }
  const tail =
    destEnd === -1
      ? null
      : scanOptionalLinkTail(text, destEnd + (pointed ? 1 : 0), lastCloseParen, budget)
  if (tail === 'exhausted' || !tail) {
    return { status: tail ? 'exhausted' : 'none' }
  }
  const delims = destDelims + tail.delims
  const destLen = destEnd - destStart
  const safeExempt =
    delims <= MAX_CONTAINER_DELIMITERS &&
    destDots <= MAX_CONTAINER_DELIMITERS &&
    (destLen <= MAX_UNBROKEN_RUN ||
      (destLen <= MAX_CONTAINER_CHARS &&
        !hasNonAscii &&
        SAFE_URL_PREFIX.test(text.slice(destStart, destStart + 8))))
  return { status: 'matched', end: tail.end, safeExempt, delims }
}
