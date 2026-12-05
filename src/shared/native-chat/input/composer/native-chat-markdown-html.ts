import { fencedLines } from './native-chat-markdown-lines'

// CommonMark's HTML blocks: what opens one, and what closes it (null: the next blank line).
const HTML_BLOCKS: readonly (readonly [RegExp, RegExp | null])[] = [
  [/^ {0,3}<(?:script|pre|style|textarea)(?:[\s>]|$)/i, /<\/(?:script|pre|style|textarea)>/i],
  [/^ {0,3}<!--/, /-->/],
  [/^ {0,3}<\?/, /\?>/],
  [/^ {0,3}<![a-z]/i, />/],
  [/^ {0,3}<!\[CDATA\[/, /\]\]>/],
  [
    /^ {0,3}<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:\s|\/?>|$)/i,
    null
  ]
]

// Any other tag alone on its line; unlike the ones above it cannot break into a paragraph.
const LONE_TAG =
  /^ {0,3}<\/?[a-z][a-z0-9-]*(?:\s+[a-z_:][\w.:-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*\s*\/?>[ \t]*$/i

/** The HTML block a line opens, as its opening and closing patterns; undefined for none. */
export function htmlOpening(line: string): readonly [RegExp, RegExp | null] | undefined {
  return HTML_BLOCKS.find(([opens]) => opens.test(line))
}

/** Whether the line at `start` is part of an HTML block, where Markdown is only HTML text. */
export function inHtmlBlock(text: string, start: number): boolean {
  let open: { closes: RegExp | null } | null = null
  let paragraph = false
  for (const { line, block: code } of fencedLines(text)) {
    const blank = line.text.trim() === ''
    if (open && open.closes === null && blank) {
      open = null
    }
    if (!open && !code) {
      const found = htmlOpening(line.text)
      if (found) {
        open = { closes: found[1] }
      } else if (!paragraph && LONE_TAG.test(line.text)) {
        open = { closes: null }
      }
    }
    if (line.start === start) {
      return open !== null
    }
    paragraph = !blank && !open && !code
    if (open?.closes?.test(line.text)) {
      open = null
    }
  }
  return false
}
