export const BLANK_LINE = /^[ \t\r]*$/

const HTML_BLOCK_START =
  /^ {0,3}<((?:pre|script|style|textarea)(?=[\s>]|$)|\?|!\[CDATA\[|![a-z]|\/?[a-z])/i

/** Reads lines in order and answers whether each is part of a raw HTML block. */
export function createHtmlBlockTracker(
  keepOuterBlockUntilBlank = true
): (rawLine: string, canOpen: boolean) => boolean {
  let end: RegExp | undefined
  return (rawLine, canOpen) => {
    if (canOpen && (!end || end === BLANK_LINE)) {
      end = findHtmlBlockEnd(rawLine) ?? end
    }
    const isHtmlBlock = end !== undefined
    if (end?.test(rawLine)) {
      // Another tag may still be open around the closed one, up to the next blank line.
      end = keepOuterBlockUntilBlank && end !== BLANK_LINE ? BLANK_LINE : undefined
    }
    return isHtmlBlock
  }
}

/** The pattern that closes the raw HTML block opened by a line; most tags close at a blank line. */
function findHtmlBlockEnd(line: string): RegExp | undefined {
  const start = HTML_BLOCK_START.exec(line)?.[1].toLowerCase()
  switch (start) {
    case undefined:
      return undefined
    case 'pre':
    case 'script':
    case 'style':
    case 'textarea':
      return new RegExp(`</${start}>`, 'i')
    case '?':
      return /\?>/
    case '![cdata[':
      return /\]\]>/
    default:
      return start.startsWith('!') ? />/ : BLANK_LINE
  }
}
