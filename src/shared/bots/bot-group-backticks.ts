import { getMarkdownFenceRanges } from '../markdown/markdown-fence-scanner'
import { createMarkdownIndentedCodeCursor } from '../markdown/markdown-indented-code-cursor'
import { replaceInlineCodeSpans } from '../markdown/markdown-inline-code-spans'
import { fencedLines } from '../native-chat/input/composer/native-chat-markdown-lines'

/** Hide backtick blocks without shifting mention offsets. Inline runs use indexed matching. */
export function blankBacktickBlocks(text: string): string {
  if (!text.includes('```')) {
    return text
  }
  // The composer scanner expects LF. Keep CRLF two characters wide.
  const lines = text.replace(/\r\n/g, ' \n').replaceAll('\r', '\n')
  const indented = createMarkdownIndentedCodeCursor(lines, getMarkdownFenceRanges(lines))
  const parts: string[] = []
  let scan = fencedLines(lines)
  for (let next = scan.next(); !next.done; next = scan.next()) {
    const { line, block } = next.value
    // A delimiter in indented code cannot open a block that swallows later prose.
    if (block?.open === line && !block.container && indented(line.start)) {
      scan = fencedLines(lines, line.end + 1)
    }
    if (block?.fence.marker.startsWith('`')) {
      parts.push(' '.repeat(line.text.length))
    } else {
      parts.push(
        line.text.includes('```')
          ? replaceInlineCodeSpans(line.text, (_, span) => ' '.repeat(span.length))
          : line.text
      )
    }
  }
  return parts.join('\n')
}
