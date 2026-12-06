import { QUOTE_MARKER, UNLAZY } from './native-chat-markdown-containers'
import {
  columns,
  leadingSpace,
  lineAt,
  type MarkdownTextChange,
  parseListItem
} from './native-chat-markdown-lines'

// Only spaces and tabs are blank; a no-break space is text.
export const blank = (line: string): boolean => /^[ \t]*$/.test(line)

/** The quote markers a line starts with, each with the space or tab after it. Markdown counts
 *  columns: a tab after a marker gives that marker one column and indents what follows by the
 *  rest, and four columns of indent make the rest code, not another marker. */
function quotePrefix(line: string): string | null {
  let end = -1
  let at = 0
  let column = 0
  // The columns a tab after the last marker has left over.
  let extra = 0
  for (;;) {
    const space = leadingSpace(line.slice(at))
    const width = columns(space, column)
    if (extra + width > 3 || line[at + space.length] !== '>') {
      return end === -1 ? null : line.slice(0, end)
    }
    column += width + 1
    at += space.length + 1
    extra = 0
    if (line[at] === ' ' || line[at] === '\t') {
      const step = columns(line[at], column)
      extra = step - 1
      column += step
      at++
    }
    end = at
  }
}

/** Whether a new empty item or quote line at `caret`, the end of its line, would come between the
 *  line and one that only goes on with its paragraph: a lazy line, indented less than `content`,
 *  which would leave the item or quote, or one four columns past it, which would turn into code. */
export function lazyBelow(text: string, caret: number, content: number): boolean {
  const line = lineAt(text, caret)
  if (!blank(text.slice(caret, line.end)) || line.end >= text.length) {
    return false
  }
  const below = lineAt(text, line.end + 1).text
  const indent = columns(leadingSpace(below))
  if (blank(below) || indent >= content + 4) {
    return !blank(below)
  }
  // Four columns in, a marker is text too.
  const item = indent < 4 && parseListItem(below)
  return indent < content && !QUOTE_MARKER.test(below) && !UNLAZY.test(below) && !item
}

/** Shift+Enter on a quoted line keeps the quote; on an empty quoted line it ends it. */
export function quoteLineBreak(text: string, caret: number): MarkdownTextChange[] | null {
  const line = lineAt(text, caret)
  const prefix = quotePrefix(line.text)
  if (!prefix || caret < line.start + prefix.length) {
    return null
  }
  if (blank(line.text.slice(prefix.length))) {
    // Ended above a line, the quote would leave that line to whatever is above it instead.
    return line.end < text.length && !blank(lineAt(text, line.end + 1).text)
      ? null
      : [{ from: line.start, to: line.end, text: '' }]
  }
  return lazyBelow(text, caret, Infinity)
    ? null
    : [{ from: caret, to: caret, text: `\n${prefix.trimEnd()} ` }]
}
