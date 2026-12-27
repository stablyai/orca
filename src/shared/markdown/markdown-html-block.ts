export const BLANK_LINE = /^[ \t\r]*$/

const HTML_BLOCK_START =
  /^ {0,3}<((?:pre|script|style|textarea)(?=[\s>]|$)|\?|!\[CDATA\[|![a-z]|\/?[a-z])/i

/** Plain-text summaries track comments separately and keep the block around an inner tag. */
export function createHtmlBlockTracker(mode: 'markdown' | 'plain' | 'chat' = 'plain') {
  let end: RegExp | undefined
  return {
    get insideBlock() {
      return end !== undefined
    },
    consume(rawLine: string, canOpen: boolean): boolean {
      if (canOpen && (!end || (mode === 'plain' && end === BLANK_LINE))) {
        end =
          mode !== 'plain' && /^ {0,3}<!--/.test(rawLine)
            ? /-->/
            : (findHtmlBlockEnd(rawLine, mode === 'chat') ?? end)
      }
      const isHtmlBlock = end !== undefined
      if (end?.test(rawLine)) {
        end = mode === 'plain' && end !== BLANK_LINE ? BLANK_LINE : undefined
      }
      return isHtmlBlock
    }
  }
}

/** The pattern that closes the raw HTML block opened by a line; most tags close at a blank line. */
function findHtmlBlockEnd(line: string, chat: boolean): RegExp | undefined {
  const start = HTML_BLOCK_START.exec(line)?.[1].toLowerCase()
  switch (start) {
    case undefined:
      return undefined
    case 'pre':
    case 'script':
    case 'style':
    case 'textarea':
      // The chat renderer ends a raw block on any of the four closing tags.
      return chat ? /<\/(?:pre|script|style|textarea)>/i : new RegExp(`</${start}>`, 'i')
    case '?':
      return /\?>/
    case '![cdata[':
      return /\]\]>/
    default:
      return start.startsWith('!') ? />/ : BLANK_LINE
  }
}
