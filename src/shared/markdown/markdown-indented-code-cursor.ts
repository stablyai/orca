import { BLANK_LINE, HEADING_OR_BREAK_LINE, INDENTED_CODE } from './markdown-code-span-scanner'
import {
  createMarkdownFenceRangeCursor,
  findMarkdownLineEnd,
  skipMarkdownLineBreak,
  type MarkdownFenceRanges
} from './markdown-fence-scanner'

// List items and footnotes own the indented lines after them, so those lines read as prose.
export const INDENTED_CONTENT_OWNER = /^ {0,3}(?:(?:[*+-]|\d{1,9}[.)])(?:[ \t]|$)|\[\^[^\]]+\]:)/
const UNINDENTED_TEXT = /^[^ \t]/

/**
 * Whether an offset is in a top-level indented code block that opens after a blank line, a fence, a
 * heading, a rule or the start of the text; offsets must be asked in ascending order.
 */
export function createMarkdownIndentedCodeCursor(
  content: string,
  fences: MarkdownFenceRanges
): (offset: number) => boolean {
  const inFence = createMarkdownFenceRangeCursor(fences)
  let nextLineStart = 0
  let inParagraph = false
  let inOwner = false
  let isCode = false

  const readLine = (): void => {
    const lineStart = nextLineStart
    const lineEnd = findMarkdownLineEnd(content, lineStart)
    const line = content.slice(lineStart, lineEnd)
    nextLineStart = lineEnd < content.length ? skipMarkdownLineBreak(content, lineEnd) : Infinity
    isCode = false
    if (inFence(lineStart)) {
      inParagraph = false
      inOwner = inOwner && !UNINDENTED_TEXT.test(line)
    } else if (BLANK_LINE.test(line)) {
      inParagraph = false
    } else if (INDENTED_CODE.test(line)) {
      isCode = !inParagraph && !inOwner
      inParagraph = !isCode
    } else {
      inOwner =
        INDENTED_CONTENT_OWNER.test(line) || (inOwner && (inParagraph || line.startsWith(' ')))
      inParagraph = !HEADING_OR_BREAK_LINE.test(line)
    }
  }

  return (offset) => {
    while (nextLineStart <= offset) {
      readLine()
    }
    return isCode
  }
}
