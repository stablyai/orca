const RUN = 1_024
const CHARS = 16_000
const DELIMS = 256
export { RUN as MAX_UNBROKEN_RUN, CHARS as MAX_CONTAINER_CHARS, DELIMS as MAX_CONTAINER_DELIMITERS }
export type LinkDestinationScan =
  | { status: 'none' | 'exhausted' }
  | { status: 'matched'; end: number; safeExempt: boolean; delims: number }
export type HtmlTagScan =
  | { status: 'none' | 'exhausted' }
  | { status: 'matched'; end: number; cost: number }
type ScanBudget = { remaining: number }
const INLINE_DELIMS = new Set([42, 95, 126, 96, 91, 93, 60, 36, 38, 64])
const SAFE_URL = /^(?:https?:\/\/|mailto:|file:\/\/|\/|#|\.\.?\/)/i
const DATA_IMG = /^data:image\/[a-z0-9.+-]{1,50}(?:;[a-z0-9._=-]{1,40})*;base64,/i
const HTML_ENTITY = /^&(?:#[0-9]{1,5}|#x[0-9a-f]{1,4}|[a-z]{2,8});/i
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
  for (let i = text.indexOf('`', from); i !== -1;) {
    let end = i + 1
    while (text.charCodeAt(end) === 96) {
      end++
    }
    if (end - i === ticks) {
      return i
    }
    i = text.indexOf('`', end)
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
function scanBase64DataImage(text: string, start: number, limit: number, entities = false): number {
  const m =
    (text.charCodeAt(start) | 32) === 100 ? DATA_IMG.exec(text.slice(start, start + 160)) : null
  let i = m ? start + m[0].length : -1
  const dataStart = i
  while (m && i <= limit) {
    const c = text.charCodeAt(i)
    const em = !isBase64(c) && entities && c === 38 ? HTML_ENTITY.exec(text.slice(i, i + 12)) : null
    if (!isBase64(c) && !em) {
      break
    }
    i += em ? em[0].length : 1
  }
  return i > dataStart ? i : -1
}
export function scanInlineHtmlTag(text: string, lt: number, b: ScanBudget): HtmlTagScan {
  const open = execAt(HTML_OPEN, text, lt)
  if (!open) {
    return { status: 'none' }
  }
  const isImg = open[0].slice(1).toLowerCase() === 'img'
  let cost = 2
  for (let i = lt + open[0].length; ;) {
    const close = execAt(HTML_CLOSE, text, i)
    if (close) {
      return (b.remaining -= close[0].length) < 0
        ? { status: 'exhausted' }
        : { status: 'matched', end: i + close[0].length, cost }
    }
    const attr = execAt(HTML_ATTR, text, i)
    if (!attr || (b.remaining -= attr[0].length) < 0) {
      return { status: b.remaining < 0 || (b.remaining -= i - lt) < 0 ? 'exhausted' : 'none' }
    }
    const name = attr[1].toLowerCase()
    i += attr[0].length
    if (attr[2]) {
      const dEnd =
        isImg && name === 'src' ? scanBase64DataImage(text, i, text.length - 1, true) : -1
      if (dEnd !== -1 && text.charCodeAt(dEnd) === attr[2].charCodeAt(0)) {
        i = dEnd + 1
        continue
      }
      const end = text.indexOf(attr[2], i)
      const len = end === -1 ? text.length - i : end - i
      if ((b.remaining -= len) < 0 || end === -1) {
        return { status: b.remaining < 0 ? 'exhausted' : 'none' }
      }
      const isUrl =
        (name === 'src' || name === 'href') && len <= CHARS && SAFE_URL.test(text.slice(i, i + 8))
      cost += isUrl ? 0 : len
      i = end + 1
    } else if (attr[3]) {
      cost += attr[3].length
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
  const win = re ? text.slice(i, Math.min(maxEnd + 1, i + RUN + 3)) : ''
  const m = re ? re.exec(win) : null
  if (re && (b.remaining -= m ? m[0].length : win.length) < 0) {
    return 'exhausted'
  }
  if (!m || m[0].length - 2 > RUN) {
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
  const dEnd = scanBase64DataImage(text, destStart, maxEnd)
  if (dEnd !== -1) {
    const c = dEnd <= maxEnd ? text.charCodeAt(dEnd) : -1
    const tail = (pointed ? c === 62 : c === 41 || isMarkdownWhitespace(c))
      ? scanLinkTail(text, dEnd + (pointed ? 1 : 0), maxEnd, b)
      : null
    if (tail && tail !== 'exhausted') {
      return {
        status: 'matched',
        end: tail.end,
        safeExempt: true,
        delims: (pointed ? 1 : 0) + tail.delims
      }
    }
    if (tail === 'exhausted' || (b.remaining -= dEnd - destStart) < 0) {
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
  const okUrl = len <= CHARS && !hasNonAscii && SAFE_URL.test(text.slice(destStart, destStart + 8))
  const safeExempt = delims <= DELIMS && destDots <= DELIMS && (len <= RUN || okUrl)
  return { status: 'matched', end: tail.end, safeExempt, delims }
}
