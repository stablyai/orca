import { createMarkdownCodeSpanScanner } from '../markdown/markdown-code-span-scanner'
import { fencedLines } from '../native-chat/input/composer/native-chat-markdown-lines'

/** Hide backtick blocks without shifting mention offsets. */
export function blankBacktickBlocks(text: string): string {
  if (!text.includes('```')) {
    return text
  }
  // The composer scanner expects LF. Keep CRLF two characters wide.
  const lines = text.replace(/\r\n/g, ' \n').replaceAll('\r', '\n')
  const parts: string[] = []
  const scan = fencedLines(lines, 0, { respectIndentedCode: true })
  for (const { line, block, indentedCode } of scan) {
    const code = indentedCode || block?.fence.marker.startsWith('`')
    parts.push(code ? ' '.repeat(line.text.length) : line.text)
  }

  // An inline span can cross a line break, but not a blank line or a fenced block.
  const prose = parts.join('\n')
  if (!prose.includes('```')) {
    return prose
  }
  const spans = createMarkdownCodeSpanScanner(prose)
  const result: string[] = []
  let cursor = 0
  for (const run of prose.matchAll(/`+/g)) {
    if (run.index < cursor) {
      continue
    }
    const end = spans.findSpanEnd(run.index)
    if (end !== null) {
      result.push(prose.slice(cursor, run.index), ' '.repeat(end - run.index))
      cursor = end
    }
  }
  return result.join('') + prose.slice(cursor)
}
