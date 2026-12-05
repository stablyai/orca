export type LinearMarkdownBlock = {
  /** Zero-based character offset in the input source. */
  start: number
  /** One-based line number in the input source. */
  line: number
  text: string
}

// Footnotes, raw HTML blocks, container directives, and display math can span blocks.
const DOCUMENT_WIDE_SYNTAX = /^ {0,3}(?:<[A-Za-z!?/]|:::|\$\$|\\\[)|\[\^/m
// Reference link definitions apply document-wide, even inside quotes or list items.
const REFERENCE_DEFINITION_PATTERN =
  /^[ \t]*(?:(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t]))[ \t]*)*\[(?:\\[\s\S]|[^[\]\\])+\]:/m
// A backtick fence's info string cannot contain a backtick, so inline code spans do not open a fence.
const FENCE_PATTERN = /^ {0,3}(`{3,}(?![^`\r\n]*`)|~{3,})/
const BLANK_LINE_PATTERN = /^[ \t]*$/
// After a blank line, indented content or a list item can continue the previous block.
const CONTINUATION_PATTERN = /^(?:[ \t]|(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$))/

/**
 * Pure linear line scanner that cuts Markdown at blank lines closing every open block.
 * Returns null when document-wide syntax requires rendering the source as one block.
 */
export function splitMarkdownStreamBlocks(source: string): LinearMarkdownBlock[] | null {
  if (
    source.startsWith('\uFEFF') ||
    DOCUMENT_WIDE_SYNTAX.test(source) ||
    REFERENCE_DEFINITION_PATTERN.test(source)
  ) {
    return null
  }
  const blocks: LinearMarkdownBlock[] = []
  let blockStart = 0
  let blockLine = 1
  let lineStart = 0
  let lineNumber = 1
  let fence: string | null = null
  let fenceIndent = 0
  let afterBlankLine = false

  for (const rawLine of source.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    const opener = FENCE_PATTERN.exec(line)?.[1]
    if (fence !== null) {
      // A line to the left of an indented fence may end its enclosing container, which we do not track.
      if (/\S/.test(line.slice(0, fenceIndent))) {
        break
      }
      if (
        opener &&
        opener[0] === fence[0] &&
        opener.length >= fence.length &&
        BLANK_LINE_PATTERN.test(line.slice(line.indexOf(opener) + opener.length))
      ) {
        fence = null
      }
    } else if (BLANK_LINE_PATTERN.test(line)) {
      afterBlankLine = true
    } else {
      if (
        afterBlankLine &&
        lineStart > blockStart &&
        !CONTINUATION_PATTERN.test(line) &&
        !line.startsWith('\uFEFF')
      ) {
        blocks.push({
          start: blockStart,
          line: blockLine,
          text: source.slice(blockStart, lineStart)
        })
        blockStart = lineStart
        blockLine = lineNumber
      }
      afterBlankLine = false
      fence = opener ?? null
      if (opener) {
        fenceIndent = line.indexOf(opener)
      }
    }
    lineStart += rawLine.length + 1
    lineNumber += 1
  }

  blocks.push({ start: blockStart, line: blockLine, text: source.slice(blockStart) })
  return blocks
}

/** Splits Markdown linearly, falling back to a single whole-document block on cross-block syntax. */
export function splitMarkdownLinearBlocks(source: string): readonly LinearMarkdownBlock[] {
  return splitMarkdownStreamBlocks(source) ?? [{ start: 0, line: 1, text: source }]
}
