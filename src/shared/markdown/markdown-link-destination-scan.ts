export const MAX_UNBROKEN_RUN = 1_024
export const MAX_CONTAINER_CHARS = 16_000
export const MAX_CONTAINER_DELIMITERS = 256
export type LinkDestinationScan =
  | { status: 'none' }
  | { status: 'exhausted' }
  | { status: 'matched'; end: number; safeExempt: boolean; delims: number }
export type HtmlTagScan =
  | { status: 'none' }
  | { status: 'exhausted' }
  | { status: 'matched'; end: number }
type ScanBudget = { remaining: number }
const MAX_RUN = MAX_UNBROKEN_RUN
const MAX_CHARS = MAX_CONTAINER_CHARS
const MAX_DELIMS = MAX_CONTAINER_DELIMITERS
const INLINE_DELIMS = new Set([42, 95, 126, 96, 91, 93, 60, 36, 38, 64])
const SAFE_URL = /^(?:https?:\/\/|mailto:|file:\/\/|\/|#|\.\.?\/)/i
const DATA_IMG = /^data:image\/[a-z0-9.+-]{1,50};base64,/i
const WS_RE = /[ \t\r\n]*/y
const HTML_OPEN = /<[A-Za-z][A-Za-z0-9-]*/y
const HTML_CLOSE = /[ \t\r\n]*\/?>/y
const HTML_ATTR =
  /[ \t\r\n]+([A-Za-z_:][A-Za-z0-9_.:-]*)(?:[ \t\r\n]*=[ \t\r\n]*(?:(["'])|([^\s"'=<>`]+)))?/y
const TITLE_RE: Record<number, RegExp> = {
  34: /^"(?:\\[\s\S]|[^"\\])*"/,
  39: /^'(?:\\[\s\S]|[^'\\])*'/,
  40: /^\((?:\\[\s\S]|[^()\\])*\)/
}
export const isBase64 = (c: number): boolean =>
  (c | 32) >= 97 ? (c | 32) <= 122 : c >= 48 ? c <= 57 || c === 61 : c === 43 || c === 47
export const isInlineDelimiter = (code: number): boolean => INLINE_DELIMS.has(code)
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
const execAt = (re: RegExp, text: string, pos: number): RegExpExecArray | null => (
  (re.lastIndex = pos),
  re.exec(text)
)
function skipWs(text: string, pos: number, limit: number, b: ScanBudget): number {
  const m = execAt(WS_RE, text, pos)
  const end = Math.min(limit + 1, pos + (m ? m[0].length : 0))
  return (b.remaining -= end - pos) < 0 ? -1 : end
}
function scanBase64DataImage(text: string, start: number, limit: number): number {
  const m =
    (text.charCodeAt(start) | 32) === 100 ? DATA_IMG.exec(text.slice(start, start + 70)) : null
  if (!m) {
    return -1
  }
  let i = start + m[0].length
  const dataStart = i
  while (i <= limit && isBase64(text.charCodeAt(i))) {
    i++
  }
  return i > dataStart ? i : -1
}
// Skips valid CommonMark inline HTML open tags so attribute brackets never open link labels and <img src="data:image/..."> stays intact.
export function scanInlineHtmlTag(text: string, lt: number, b: ScanBudget): HtmlTagScan {
  const open = execAt(HTML_OPEN, text, lt)
  if (!open) {
    return { status: 'none' }
  }
  const isImg = open[0].slice(1).toLowerCase() === 'img'
  for (let i = lt + open[0].length; ;) {
    const close = execAt(HTML_CLOSE, text, i)
    if (close) {
      return (b.remaining -= close[0].length) < 0
        ? { status: 'exhausted' }
        : { status: 'matched', end: i + close[0].length }
    }
    const attr = execAt(HTML_ATTR, text, i)
    if (!attr || (b.remaining -= attr[0].length) < 0) {
      return { status: b.remaining < 0 || (b.remaining -= i - lt) < 0 ? 'exhausted' : 'none' }
    }
    const name = attr[1].toLowerCase()
    i += attr[0].length
    if (attr[2]) {
      const dataEnd = isImg && name === 'src' ? scanBase64DataImage(text, i, text.length - 1) : -1
      if (dataEnd !== -1 && text.charCodeAt(dataEnd) === attr[2].charCodeAt(0)) {
        i = dataEnd + 1
        continue
      }
      const end = text.indexOf(attr[2], i)
      const len = end === -1 ? text.length - i : end - i
      if ((b.remaining -= len) < 0 || end === -1) {
        return { status: b.remaining < 0 ? 'exhausted' : 'none' }
      }
      const okUrl =
        (name === 'src' || name === 'href') &&
        len <= MAX_CHARS &&
        SAFE_URL.test(text.slice(i, i + 8))
      if (len > MAX_RUN && !okUrl) {
        return { status: 'none' }
      }
      i = end + 1
    } else if (attr[3] && attr[3].length > MAX_RUN) {
      return { status: 'none' }
    }
  }
}
function scanLinkTail(
  text: string,
  from: number,
  maxEnd: number,
  b: ScanBudget
): { end: number; delims: number } | 'exhausted' | null {
  let i = skipWs(text, from, maxEnd, b)
  if (i === -1 || (i <= maxEnd && text.charCodeAt(i) === 41)) {
    return i === -1 ? 'exhausted' : { end: i + 1, delims: 0 }
  }
  const re = i > from && i <= maxEnd ? TITLE_RE[text.charCodeAt(i)] : undefined
  const win = re ? text.slice(i, Math.min(maxEnd + 1, i + MAX_UNBROKEN_RUN + 3)) : ''
  const m = re ? re.exec(win) : null
  if (re && (b.remaining -= m ? m[0].length : win.length) < 0) {
    return 'exhausted'
  }
  if (!m || m[0].length - 2 > MAX_UNBROKEN_RUN) {
    return null
  }
  let delims = 0
  for (let k = 1; k < m[0].length - 1; k++) {
    delims += isInlineDelimiter(m[0].charCodeAt(k)) ? 1 : 0
  }
  i = skipWs(text, i + m[0].length, maxEnd, b)
  return i === -1
    ? 'exhausted'
    : i <= maxEnd && text.charCodeAt(i) === 41
      ? { end: i + 1, delims }
      : null
}
// Validates CommonMark link destination (bare or <...>) + optional title and checks safe content.
export function scanCompleteLinkDestination(
  text: string,
  openParen: number,
  maxEnd: number,
  b: ScanBudget
): LinkDestinationScan {
  const pos = skipWs(text, openParen + 1, maxEnd, b)
  if (pos === -1 || pos > maxEnd) {
    return { status: pos === -1 ? 'exhausted' : 'none' }
  }
  const pointed = text.charCodeAt(pos) === 60
  const destStart = pointed ? pos + 1 : pos
  const dataEnd = scanBase64DataImage(text, destStart, maxEnd)
  if (dataEnd !== -1) {
    const c = dataEnd <= maxEnd ? text.charCodeAt(dataEnd) : -1
    const ok = pointed ? c === 62 : c === 41 || isMarkdownWhitespace(c)
    const tail = ok ? scanLinkTail(text, dataEnd + (pointed ? 1 : 0), maxEnd, b) : null
    if (tail && tail !== 'exhausted') {
      return {
        status: 'matched',
        end: tail.end,
        safeExempt: true,
        delims: (pointed ? 1 : 0) + tail.delims
      }
    }
    if (tail === 'exhausted' || (b.remaining -= dataEnd - destStart) < 0) {
      return { status: 'exhausted' }
    }
  }
  let destEnd = -1
  let depth = 0
  let escaped = false
  let destDelims = pointed ? 1 : 0
  let destDots = 0
  let hasNonAscii = false
  for (let i = destStart; i <= maxEnd; i++) {
    if (--b.remaining < 0) {
      return { status: 'exhausted' }
    }
    const code = text.charCodeAt(i)
    if (!pointed && isMarkdownWhitespace(code) && depth === 0 && i > destStart) {
      destEnd = i
      break
    }
    if (code < 0x20 || code === 0x7f || (!pointed && isMarkdownWhitespace(code))) {
      return { status: 'none' }
    }
    if (escaped) {
      escaped = false
    } else if (code === 92) {
      escaped = true
      destDelims++
      continue
    } else if (pointed ? code === 62 : code === 41 && depth === 0) {
      destEnd = i
      break
    } else if (pointed ? code === 60 : code === 40 && ++depth > 32) {
      return { status: 'none' }
    } else if (!pointed && (code === 40 || code === 41)) {
      depth -= code === 41 ? 1 : 0
      continue
    }
    hasNonAscii ||= code > 0x7e
    destDelims += isInlineDelimiter(code) ? 1 : 0
    destDots += code === 46 ? 1 : 0
  }
  const tail = destEnd === -1 ? null : scanLinkTail(text, destEnd + (pointed ? 1 : 0), maxEnd, b)
  if (!tail || tail === 'exhausted') {
    return { status: tail ? 'exhausted' : 'none' }
  }
  const delims = destDelims + tail.delims
  const len = destEnd - destStart
  const okUrl =
    len <= MAX_CHARS && !hasNonAscii && SAFE_URL.test(text.slice(destStart, destStart + 8))
  const safeExempt = delims <= MAX_DELIMS && destDots <= MAX_DELIMS && (len <= MAX_RUN || okUrl)
  return { status: 'matched', end: tail.end, safeExempt, delims }
}
