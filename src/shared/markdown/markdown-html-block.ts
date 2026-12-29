export const BLANK_LINE = /^[ \t\r]*$/

const HTML_BLOCK_START =
  /^ {0,3}<((?:pre|script|style|textarea)(?=[\s>]|$)|\?|!\[CDATA\[|![a-z]|\/?[a-z])/i
const HTML_COMMENT_START = /^ {0,3}<!--/
const CLOSE_COMMENT = /-->/
const CLOSE_PRE = /<\/pre>/i
const CLOSE_SCRIPT = /<\/script>/i
const CLOSE_STYLE = /<\/style>/i
const CLOSE_TEXTAREA = /<\/textarea>/i
const CLOSE_PI = /\?>/
const CLOSE_CDATA = /\]\]>/
const CLOSE_DECL = />/

class HtmlBlockTracker {
  private end: RegExp | undefined = undefined

  constructor(private readonly mode: 'markdown' | 'plain') {}

  get insideBlock(): boolean {
    return this.end !== undefined
  }

  consume(rawLine: string, canOpen: boolean): boolean {
    if (canOpen && (!this.end || (this.mode === 'plain' && this.end === BLANK_LINE))) {
      this.end =
        this.mode === 'markdown' && HTML_COMMENT_START.test(rawLine)
          ? CLOSE_COMMENT
          : (findHtmlBlockEnd(rawLine) ?? this.end)
    }
    const isHtmlBlock = this.end !== undefined
    if (this.end?.test(rawLine)) {
      this.end = this.mode === 'plain' && this.end !== BLANK_LINE ? BLANK_LINE : undefined
    }
    return isHtmlBlock
  }
}

/** Plain-text summaries track comments separately and keep the block around an inner tag. */
export function createHtmlBlockTracker(mode: 'markdown' | 'plain' = 'plain') {
  return new HtmlBlockTracker(mode)
}

/** The pattern that closes the raw HTML block opened by a line; most tags close at a blank line. */
function findHtmlBlockEnd(line: string): RegExp | undefined {
  const start = HTML_BLOCK_START.exec(line)?.[1].toLowerCase()
  switch (start) {
    case undefined:
      return undefined
    case 'pre':
      return CLOSE_PRE
    case 'script':
      return CLOSE_SCRIPT
    case 'style':
      return CLOSE_STYLE
    case 'textarea':
      return CLOSE_TEXTAREA
    case '?':
      return CLOSE_PI
    case '![cdata[':
      return CLOSE_CDATA
    default:
      return start.startsWith('!') ? CLOSE_DECL : BLANK_LINE
  }
}
