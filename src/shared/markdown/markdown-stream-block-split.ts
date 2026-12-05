/** Blocks larger than this switch from remark to the linear WASM Markdown parser. */
export const LINEAR_PARSE_MIN_CHARS = 4_000

export type LinearMarkdownBlock = {
  /** Zero-based character offset in the input source. */
  start: number
  /** One-based line number in the input source. */
  line: number
  text: string
}

// Reference link definitions apply document-wide, even inside quotes or list items.
const REFERENCE_DEFINITION_LINE =
  /^[ \t]*(?:(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t]))[ \t]*)*\[(?:\\.|[^[\]\\])+\]:/
const FOOTNOTE_SYNTAX = /\[\^/
// Non-void raw HTML blocks and container directives can span subsequent lines, never earlier blocks.
const FORWARD_BLOCK_SYNTAX = /^ {0,3}(?:<(?!br\b|hr\b|wbr\b|img\b)[A-Za-z!?/]|:::)/i
// A backtick fence's info string cannot contain a backtick, so inline code spans do not open a fence.
const FENCE_PATTERN = /^ {0,3}(`{3,}(?![^`\r\n]*`)|~{3,})/
const DISPLAY_MATH_DOLLAR_OPEN = /^ {0,3}\$\$/
const DISPLAY_MATH_BRACKET_OPEN = /^ {0,3}\\\[/
const BLANK_LINE_PATTERN = /^[ \t]*$/
// After a blank line, indented content or a list item can continue the previous block.
const CONTINUATION_PATTERN = /^(?:[ \t]|(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$))/

/**
 * Pure linear line scanner that cuts Markdown at blank lines closing every open block.
 * Returns null only when document-wide syntax outside fences (reference definitions, footnotes,
 * or leading BOM) requires rendering the source as one block.
 */
export function splitMarkdownStreamBlocks(source: string): LinearMarkdownBlock[] | null {
  if (source.startsWith('\uFEFF')) {
    return null
  }
  const blocks: LinearMarkdownBlock[] = []
  let blockStart = 0
  let blockLine = 1
  let lineStart = 0
  let lineNumber = 1
  let fence: string | null = null
  let displayMathCloser: '$$' | '\\]' | null = null
  let afterBlankLine = false

  for (const rawLine of source.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (fence !== null) {
      const opener = FENCE_PATTERN.exec(line)?.[1]
      if (
        opener &&
        opener[0] === fence[0] &&
        opener.length >= fence.length &&
        BLANK_LINE_PATTERN.test(line.slice(line.indexOf(opener) + opener.length))
      ) {
        fence = null
      }
    } else if (displayMathCloser !== null) {
      if (line.trimEnd().endsWith(displayMathCloser)) {
        displayMathCloser = null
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
      const opener = FENCE_PATTERN.exec(line)?.[1]
      if (opener) {
        fence = opener
      } else if (DISPLAY_MATH_DOLLAR_OPEN.test(line)) {
        const trimmed = line.trim()
        if (trimmed === '$$' || !trimmed.endsWith('$$')) {
          displayMathCloser = '$$'
        }
      } else if (DISPLAY_MATH_BRACKET_OPEN.test(line)) {
        if (!line.trimEnd().endsWith('\\]')) {
          displayMathCloser = '\\]'
        }
      } else if (REFERENCE_DEFINITION_LINE.test(line) || FOOTNOTE_SYNTAX.test(line)) {
        return null
      } else if (FORWARD_BLOCK_SYNTAX.test(line)) {
        break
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
