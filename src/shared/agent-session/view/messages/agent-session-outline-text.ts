// Text for outline previews, apart from the transcript projection so that a reader thread can load it.
import { iterateProcessOutputLines } from '../../../process-observation/process-output-field-scanner'
import { createMarkdownFenceTracker } from '../../../markdown/markdown-fence-scanner'
import { stripInlineMarkdown } from '../../../markdown/markdown-plain-inline'
import { isTableDelimiter, splitTableCells } from '../../../markdown/markdown-plain-text'
import { isNativeChatDirectiveLine } from '../../../native-chat/visuals/native-chat-visual-directive'

/** Cap previews on the host because the rail hides prose beyond two lines. */
export const AGENT_SESSION_OUTLINE_PREVIEW_MAX_CHARS = 200

/** Cuts on a code-point boundary so a clipped emoji never leaves a lone surrogate. */
export function truncateOutlinePreview(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text
  }
  const last = text.charCodeAt(maxChars - 1)
  const end = last >= 0xd800 && last <= 0xdbff ? maxChars - 1 : maxChars
  return text.slice(0, end).trimEnd()
}

// Far past the preview cap, so a link's address or a wrapped mark's closer is still read.
const REPLY_SCAN_MAX_CHARS = 4_000

const BLOCK_START = /^(?:>|(?:#{1,6}|[-*+]|\d+[.)])\s)/

const tableCells = (row: string): string[] =>
  splitTableCells(row.slice(0, REPLY_SCAN_MAX_CHARS)).map((cell) => cell.replace(/\\\|/g, '|'))

/** A reply as preview prose: fenced code, directive lines, rules, table pipes and markdown markers
 *  dropped, cut to the preview cap. */
export function outlineReplyProse(markdown: string): string {
  const paragraphs: string[] = []
  let inParagraph = false
  let previous = ''
  let previousPrefix = ''
  // What a table's lines start with (such as a quote mark), while inside one.
  let tablePrefix: string | undefined
  let length = 0
  const fences = createMarkdownFenceTracker()
  // Lazily, stopping at the limit: a reply can be many thousands of lines.
  for (const raw of iterateProcessOutputLines(markdown)) {
    const line = raw.trim()
    const continues = inParagraph
    inParagraph = false
    const above = previous
    const abovePrefix = previousPrefix
    previous = ''
    const openTable = tablePrefix
    tablePrefix = undefined
    if (fences.consume(line) || fences.insideFence) {
      continue
    }
    if (isNativeChatDirectiveLine(raw)) {
      continue
    }
    const text = line.replace(/^(?:[#>]+|(?:[-*+]|\d+[.)])(?:\s+\[[ xX]\](?=\s))?)\s+/, '')
    const prefix = line.slice(0, line.length - text.length).trimEnd()
    // A quoted list item or heading starts its own block, so it is no part of a table.
    const startsBlock = BLOCK_START.test(text)
    previous = startsBlock ? '' : text
    previousPrefix = prefix
    // Both lines sit in the same quote, or the delimiter is indented under a list item.
    const sameBlock =
      prefix === abovePrefix
        ? /^>*$/.test(prefix)
        : prefix === '' && /^\s/.test(raw) && !/^[#>]/.test(abovePrefix)
    if (
      sameBlock &&
      above.includes('|') &&
      isTableDelimiter(text) &&
      splitTableCells(above).length === splitTableCells(text).length
    ) {
      tablePrefix = prefix
      if (continues) {
        // Only now is the line above known to be a header, not prose with pipes.
        paragraphs.push(paragraphs.pop()!.slice(0, -above.length), ...tableCells(above))
      }
      continue
    }
    // A blank line, a rule or another block ends the table.
    if (prefix === openTable && !startsBlock && /[|\p{L}\p{N}]/u.test(text)) {
      tablePrefix = prefix
    }
    if (!/[\p{L}\p{N}]/u.test(text)) {
      continue
    }
    if (tablePrefix !== undefined) {
      paragraphs.push(...tableCells(text))
    } else {
      // Bold can wrap onto the next line, so a paragraph is cleaned as a whole.
      paragraphs.push(continues && text === line ? `${paragraphs.pop()}\n${text}` : text)
      inParagraph = true
    }
    length += text.length
    if (length > REPLY_SCAN_MAX_CHARS) {
      break
    }
  }
  return truncateOutlinePreview(
    paragraphs
      .map((text) => stripInlineMarkdown(text.slice(0, REPLY_SCAN_MAX_CHARS)))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim(),
    AGENT_SESSION_OUTLINE_PREVIEW_MAX_CHARS
  )
}
