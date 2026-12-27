import { isUtf8 } from 'node:buffer'

const ATTRIBUTES = `[^<>"']*(?:(?:"[^"<]*"|'[^'<]*')[^<>"']*){0,999}>`
const TEXT_ELEMENTS = 'script|style|title|textarea|pre|xmp|iframe|noembed|noframes'
// One comment, one element whose text isn't read as markup, or one tag.
const HTML_TOKEN = new RegExp(
  `<!--[^]*?-->|(<(${TEXT_ELEMENTS})(?=[\\s/>])${ATTRIBUTES})([^]*?)</\\2\\s*>|` +
    `<(?!(?:${TEXT_ELEMENTS}|plaintext)[\\s/>])(?:/?[a-z]|!doctype)${ATTRIBUTES}`,
  'iy'
)
const UNSURE_HTML = /<\/?style|^<!---?>|--!>|^<(?!!--)[^]*<!--/i
const UNSURE_STYLE =
  /^style[^>]*\stype\s*=(?!\s*["']?text\/css\b)|<(?:[!?]|\/(?!style\s*>$)|style|script)/i
// Bounded, as a long repeat overflows the stack.
const CSS_TEXT =
  /\\[^\s\da-f]|\/\*[^]*?(?:\*\/|$)|"[^"\\\r\n]*(?:\\.[^"\\\r\n]*){0,999}"|'[^'\\\r\n]*(?:\\.[^'\\\r\n]*){0,999}'/gi
// An open string, or a line break that can belong to the escape before it.
const UNSURE_CSS = /["']|\\[\da-f]{0,6}[ \t\r\n]+\./i

/** Slack guesses a file's type from its bytes and takes a CSS line like `.text` or `.v2 ` for
 *  assembler or troff, so the page shows as a binary. Inside <style>, line breaks before a "."
 *  become spaces: the same CSS at the same size. When in doubt, the page goes unchanged. */
export function slackHtmlUploadBytes(name: string, bytes: Buffer, maxBytes: number): Buffer {
  const readable = /\.html?$/i.test(name) && bytes.length <= maxBytes && isUtf8(bytes)
  const page = readable ? bytes.toString('latin1') : ''
  // A policy can allow a style by the hash of its exact text.
  if (!page || (/content-security-policy/i.test(page) && /sha(?:256|384|512)-/i.test(page))) {
    return bytes
  }
  const sent = Buffer.from(bytes)
  const markup = /<(?=[a-z!?/])/gi
  const lastStyle = page.toLowerCase().lastIndexOf('</style')
  for (let tags = 0; markup.lastIndex < lastStyle && markup.test(page); tags++) {
    const index = markup.lastIndex - 1
    HTML_TOKEN.lastIndex = index
    const [token, open, element, text] = HTML_TOKEN.exec(page) ?? []
    if (!token || open?.endsWith('/>') || tags > 20_000) {
      return bytes // Unclosed, foreign markup, or too much for the app's main thread.
    }
    const isStyle = element?.toLowerCase() === 'style'
    if (
      isStyle
        ? UNSURE_STYLE.test(token.slice(1)) || UNSURE_CSS.test(text.replace(CSS_TEXT, ''))
        : UNSURE_HTML.test(token)
    ) {
      return bytes
    }
    if (isStyle) {
      joinLinesBeforeDots(sent.subarray(index + open.length, index + open.length + text.length))
    }
    markup.lastIndex = index + token.length
  }
  return sent
}

function joinLinesBeforeDots(css: Buffer): void {
  const [tab, lf, cr, space, dot] = Buffer.from('\t\n\r .')
  for (let i = css.length - 1, beforeDot = false; i >= 0; i--) {
    css[i] = beforeDot && (css[i] === lf || css[i] === cr) ? space : css[i]
    beforeDot = css[i] === dot || (beforeDot && (css[i] === space || css[i] === tab))
  }
}
