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

function scanOptionalLinkTail(
  text: string,
  from: number,
  lastCloseParen: number,
  scanBudget: { remaining: number },
  hadWhitespace: boolean
): { end: number; delims: number } | 'exhausted' | null {
  let i = from
  let delims = 0
  while (i <= lastCloseParen && isMarkdownWhitespace(text.charCodeAt(i))) {
    if (--scanBudget.remaining < 0) {
      return 'exhausted'
    }
    hadWhitespace = true
    i++
  }
  if (i <= lastCloseParen && text.charCodeAt(i) === 41) {
    return { end: i + 1, delims }
  }
  if (!hadWhitespace || i > lastCloseParen) {
    return null
  }
  const opener = text.charCodeAt(i)
  const closer = opener === 34 ? 34 : opener === 39 ? 39 : opener === 40 ? 41 : -1
  if (closer === -1) {
    return null
  }
  i++
  const titleStart = i
  let escaped = false
  while (i <= lastCloseParen) {
    if (--scanBudget.remaining < 0) {
      return 'exhausted'
    }
    if (i - titleStart > MAX_UNBROKEN_RUN) {
      return null
    }
    const code = text.charCodeAt(i)
    if (escaped) {
      escaped = false
    } else if (code === 92) {
      escaped = true
      delims++
      i++
      continue
    } else if (code === closer) {
      i++
      break
    } else if (opener === 40 && code === 40) {
      return null
    }
    if (isInlineDelimiter(code)) {
      delims++
    }
    i++
  }
  while (i <= lastCloseParen && isMarkdownWhitespace(text.charCodeAt(i))) {
    if (--scanBudget.remaining < 0) {
      return 'exhausted'
    }
    i++
  }
  return i <= lastCloseParen && text.charCodeAt(i) === 41 ? { end: i + 1, delims } : null
}

// Validates CommonMark link destination (bare or <...>) + optional title and checks safe content.
export function scanCompleteLinkDestination(
  text: string,
  openParen: number,
  lastCloseParen: number,
  scanBudget: { remaining: number }
): LinkDestinationScan {
  if (openParen >= lastCloseParen) {
    return { status: 'none' }
  }
  let pos = openParen + 1
  while (pos <= lastCloseParen && isMarkdownWhitespace(text.charCodeAt(pos))) {
    if (--scanBudget.remaining < 0) {
      return { status: 'exhausted' }
    }
    pos++
  }
  if (pos > lastCloseParen) {
    return { status: 'none' }
  }
  const pointed = text.charCodeAt(pos) === 60
  const destStart = pointed ? pos + 1 : pos
  let destEnd = -1
  let afterDest = -1
  let depth = 0
  let escaped = false
  let destDelims = pointed ? 1 : 0
  let destDots = 0
  let hasNonAscii = false

  for (let i = destStart; i <= lastCloseParen; i++) {
    if (--scanBudget.remaining < 0) {
      return { status: 'exhausted' }
    }
    const code = text.charCodeAt(i)
    if (pointed) {
      if (code === 10 || code === 13 || code < 0x20 || code === 0x7f) {
        return { status: 'none' }
      }
      if (!escaped) {
        if (code === 92) {
          escaped = true
          destDelims++
          continue
        }
        if (code === 60) {
          return { status: 'none' }
        }
        if (code === 62) {
          destEnd = i
          afterDest = i + 1
          break
        }
      } else {
        escaped = false
      }
    } else {
      if (isMarkdownWhitespace(code)) {
        if (depth !== 0 || i === destStart) {
          return { status: 'none' }
        }
        destEnd = i
        afterDest = i
        break
      }
      if (code < 0x20 || code === 0x7f) {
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
            destEnd = i
            afterDest = i
            break
          }
          depth--
          continue
        }
      } else {
        escaped = false
      }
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
  if (destEnd === -1) {
    return { status: 'none' }
  }
  const tail = scanOptionalLinkTail(text, afterDest, lastCloseParen, scanBudget, false)
  if (tail === 'exhausted') {
    return { status: 'exhausted' }
  }
  if (!tail) {
    return { status: 'none' }
  }
  const totalDelims = destDelims + tail.delims
  const destLen = destEnd - destStart
  const safeDataImage =
    destLen > 19 &&
    text.slice(destStart, destStart + 11).toLowerCase() === 'data:image/' &&
    SAFE_DATA_IMAGE_BASE64.test(text.slice(destStart, destEnd))
  const bounded = totalDelims <= MAX_CONTAINER_DELIMITERS && destDots <= MAX_CONTAINER_DELIMITERS
  const safeUrl =
    bounded &&
    destLen <= MAX_CONTAINER_CHARS &&
    !hasNonAscii &&
    SAFE_URL_PREFIX.test(text.slice(destStart, destStart + 8))
  const safeShort = bounded && destLen <= MAX_UNBROKEN_RUN
  return {
    status: 'matched',
    end: tail.end,
    safeExempt: safeDataImage || safeUrl || safeShort,
    delims: totalDelims
  }
}
