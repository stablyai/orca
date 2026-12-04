const MAX_UNBROKEN_RUN = 1_024
const MAX_CONTAINER_CHARS = 16_000
const MAX_CONTAINER_DELIMITERS = 256
const MAX_LINK_DEST_PARENS = 32

export type LinkDestinationScan =
  | { status: 'none' }
  | { status: 'exhausted' }
  | { status: 'matched'; end: number; safeExempt: boolean; delims: number }

const INLINE_DELIMITERS = new Set([42, 95, 126, 96, 91, 93, 60, 36, 92, 38, 64])
const SAFE_URL_PREFIX = /^(?:https?:\/\/|mailto:|file:\/\/|\/|#|\.\.?\/)/i
const SAFE_DATA_IMAGE_BASE64 = /^data:image\/[a-z0-9.+-]{1,50};base64,[A-Za-z0-9+/=]+$/i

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

// Validates CommonMark link destination syntax and checks safe exemption content in one pass.
export function scanCompleteLinkDestination(
  text: string,
  openParen: number,
  lastCloseParen: number,
  scanBudget: { remaining: number }
): LinkDestinationScan {
  if (openParen >= lastCloseParen) {
    return { status: 'none' }
  }
  const destStart = openParen + 1
  let depth = 0
  let escaped = false
  let destDelims = 0
  let destDots = 0
  let hasNonAscii = false
  for (let i = destStart; i <= lastCloseParen; i++) {
    if (--scanBudget.remaining < 0) {
      return { status: 'exhausted' }
    }
    const code = text.charCodeAt(i)
    if (code < 0x20 || code === 0x7f || isMarkdownWhitespace(code)) {
      return { status: 'none' }
    }
    if (!escaped) {
      if (code === 92) {
        escaped = true
        destDelims++
        continue
      }
      if (code === 40) {
        if (++depth > MAX_LINK_DEST_PARENS) {
          return { status: 'none' }
        }
        continue
      }
      if (code === 41) {
        if (depth === 0) {
          const destLen = i - destStart
          const safeDataImage =
            destLen > 19 &&
            text.slice(destStart, destStart + 11).toLowerCase() === 'data:image/' &&
            SAFE_DATA_IMAGE_BASE64.test(text.slice(destStart, i))
          const bounded =
            destDelims <= MAX_CONTAINER_DELIMITERS && destDots <= MAX_CONTAINER_DELIMITERS
          const safeUrl =
            bounded &&
            destLen <= MAX_CONTAINER_CHARS &&
            !hasNonAscii &&
            SAFE_URL_PREFIX.test(text.slice(destStart, destStart + 8))
          const safeShort = bounded && destLen <= MAX_UNBROKEN_RUN
          return {
            status: 'matched',
            end: i + 1,
            safeExempt: safeDataImage || safeUrl || safeShort,
            delims: destDelims
          }
        }
        depth--
        continue
      }
    } else {
      escaped = false
    }
    if (code > 0x7e) {
      hasNonAscii = true
    }
    if (isInlineDelimiter(code)) {
      destDelims++
    }
    if (code === 46) {
      destDots++
    }
  }
  return { status: 'none' }
}
