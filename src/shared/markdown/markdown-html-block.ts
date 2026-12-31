export const BLANK_LINE = /^[ \t\r]*$/

const HTML_BLOCK_START =
  /^ {0,3}<((?:pre|script|style|textarea)(?=[\s>]|$)|\?|!\[CDATA\[|![a-z]|\/?[a-z])/i
const HTML_COMMENT_START = /^ {0,3}<!--/
const CLOSE_COMMENT = /-->/
// In chat, any of these closing tags ends a raw HTML block.
const CLOSE_CHAT_RAW = /<\/(?:pre|script|style|textarea)>/i
const CLOSE_PRE = /<\/pre>/i
const CLOSE_SCRIPT = /<\/script>/i
const CLOSE_STYLE = /<\/style>/i
const CLOSE_TEXTAREA = /<\/textarea>/i
const CLOSE_PI = /\?>/
const CLOSE_CDATA = /\]\]>/
const CLOSE_DECL = />/

type HtmlBlockMode = 'markdown' | 'plain' | 'chat'

class HtmlBlockTracker {
  private end: RegExp | undefined = undefined

  constructor(private readonly mode: HtmlBlockMode) {}

  get insideBlock(): boolean {
    return this.end !== undefined
  }

  consume(rawLine: string, canOpen: boolean): boolean {
    if (canOpen && (!this.end || (this.mode === 'plain' && this.end === BLANK_LINE))) {
      this.end =
        this.mode !== 'plain' && HTML_COMMENT_START.test(rawLine)
          ? CLOSE_COMMENT
          : (findHtmlBlockEnd(rawLine, this.mode === 'chat') ?? this.end)
    }
    const isHtmlBlock = this.end !== undefined
    if (this.end?.test(rawLine)) {
      this.end = this.mode === 'plain' && this.end !== BLANK_LINE ? BLANK_LINE : undefined
    }
    return isHtmlBlock
  }
}

/** Plain-text summaries track comments separately and keep the block around an inner tag. */
export function createHtmlBlockTracker(mode: HtmlBlockMode = 'plain') {
  return new HtmlBlockTracker(mode)
}

/** The pattern that closes the raw HTML block opened by a line; most tags close at a blank line. */
function findHtmlBlockEnd(line: string, chat: boolean): RegExp | undefined {
  const start = HTML_BLOCK_START.exec(line)?.[1].toLowerCase()
  switch (start) {
    case undefined:
      return undefined
    case 'pre':
      return chat ? CLOSE_CHAT_RAW : CLOSE_PRE
    case 'script':
      return chat ? CLOSE_CHAT_RAW : CLOSE_SCRIPT
    case 'style':
      return chat ? CLOSE_CHAT_RAW : CLOSE_STYLE
    case 'textarea':
      return chat ? CLOSE_CHAT_RAW : CLOSE_TEXTAREA
    case '?':
      return CLOSE_PI
    case '![cdata[':
      return CLOSE_CDATA
    default:
      return start.startsWith('!') ? CLOSE_DECL : BLANK_LINE
  }
}
