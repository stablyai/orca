import { trailingInlineMarkerCut } from './bot-quiet-inline-marker'
import {
  BLANK_LINE,
  HEADING_OR_BREAK_LINE,
  HTML_BLOCK_TAG,
  PARAGRAPH_OR_TABLE_BREAK,
  splitBlockquotePrefix
} from './markdown/markdown-code-span-scanner'
import {
  createMarkdownFenceTracker,
  findMarkdownLineEnd,
  skipMarkdownLineBreak
} from './markdown/markdown-fence-scanner'
import { isTextBlock, type NativeChatBlock } from './native-chat/native-chat-types'

/** A bot's whole final reply can be this marker to stay silent. */
export const BOT_QUIET_MARKER = 'NO_REPLY'

/** Markdown dressing, or the few stray characters some models fuse onto the marker (`NO_REPLYgm`,
 *  `NO_REPLY志`): one short glued token is still the marker, but a following word makes it prose and
 *  a leading `_` an identifier like `NO_REPLY_TOKEN`. */
const MARKER_TAIL = '(?:[`*_.!]*|[^\\s_]\\S{0,15})'
/** The tail is checked in a lookahead (atomic in JS) because its two alternatives overlap (`**`):
 *  matched directly, a stack of such lines followed by prose backtracks exponentially. */
const MARKER_LINE = `[\`*_]*${BOT_QUIET_MARKER}(?=${MARKER_TAIL}(?!\\S))\\S*`
const ONLY_MARKER_LINES = new RegExp(
  `^\\s*${MARKER_LINE}(?:[^\\S\\n]*\\n\\s*${MARKER_LINE})*\\s*$`,
  'u'
)

/** A standalone marker, including the model's usual Markdown dressing. A stack of marker-only
 *  lines (`NO_REPLYgm` over `NO_REPLY`) reads quiet like repeated marker-only blocks; prose
 *  between marker lines keeps the message non-quiet. */
export function isQuietBotResult(message: string): boolean {
  return ONLY_MARKER_LINES.test(message)
}

const INLINE_MARKER_START = new RegExp(`^${BOT_QUIET_MARKER}${MARKER_TAIL}[ \\t]+`, 'u')
const LEADING_MARKER_LINES = new RegExp(
  `^(?:[ \\t]*[\`*_]*${BOT_QUIET_MARKER}${MARKER_TAIL}[ \\t]*\\r?\\n(?:[ \\t]*\\r?\\n)*)+`,
  'u'
)

function withoutLeadingMarker(message: string): string {
  const start = message.trimStart()
  const prefix = LEADING_MARKER_LINES.exec(start) ?? INLINE_MARKER_START.exec(start)
  return prefix ? start.slice(prefix[0].length) : message
}

const LIST_ITEM_PREFIX = /^([ \t]*(?:[-*+]|\d{1,9}[.)]))[ \t]+/

const SETEXT_UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/
const THEMATIC_BREAK = /^(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/

function listItemPrefix(line: string) {
  const match = LIST_ITEM_PREFIX.exec(line)
  if (!match || THEMATIC_BREAK.test(line.trimStart())) {
    return undefined
  }
  const indent = columnWidth(match[0])
  const markerEnd = columnWidth(match[1])
  // Five or more columns of padding mean one space followed by indented code.
  const column = indent - markerEnd > 4 ? markerEnd + 1 : indent
  return { length: match[0].length, column, indent }
}

function columnWidth(prefix: string): number {
  let col = 0
  for (let i = 0; i < prefix.length; i += 1) {
    col += prefix.charCodeAt(i) === 9 ? 4 - (col % 4) : 1
  }
  return col
}

const indentWidth = (line: string): number => columnWidth(/^[ \t]*/.exec(line)![0])

// Fast path for code at the start of a message or after a blank line. Code immediately
// after another block needs the forward scan below to identify the preceding block.
function isIndentedCodeBlock(message: string, start: number, indent: number): boolean {
  if (indent < 4) {
    return false
  }
  let sawBlank = false
  for (let pos = start; pos > 0;) {
    const prevEnd = pos - 1
    const prevStart = prevEnd > 0 ? message.lastIndexOf('\n', prevEnd - 1) + 1 : 0
    const prev = message.slice(prevStart, prevEnd).trimEnd()
    if (!prev) {
      sawBlank = true
    } else if (sawBlank) {
      const itemPrefix = listItemPrefix(prev)
      const itemColumn = itemPrefix?.column ?? 0
      if (itemColumn <= indent && (itemPrefix || indentWidth(prev) === 0)) {
        return indent >= itemColumn + 4
      }
    } else if (indentWidth(prev) < 4) {
      return false
    }
    pos = prevStart
  }
  return true
}

function interruptsParagraph(content: string): boolean {
  return (
    PARAGRAPH_OR_TABLE_BREAK.test(content) ||
    content.startsWith('>') ||
    content.startsWith('```') ||
    content.startsWith('~~~')
  )
}

const BLOCK_TAG = new RegExp(`^</?(?:${HTML_BLOCK_TAG})(?:[ \\t>]|/>|$)`, 'i')

// A standalone tag can start a block outside a paragraph. Only a quoted
// attribute value may contain an angle bracket inside the tag.
const TAG_ATTRIBUTE = /[ \t]+[a-z_:][\w.:-]*(?:[ \t]*=[ \t]*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?/
  .source
const STANDALONE_TAG = new RegExp(
  String.raw`^<(?:/[a-z][a-z0-9-]*[ \t]*|[a-z][a-z0-9-]*(?:${TAG_ATTRIBUTE})*[ \t]*/?)>[ \t]*$`,
  'i'
)

function htmlBlockEnd(line: string, inParagraph: boolean): RegExp | undefined {
  if (!line.startsWith('<')) {
    return undefined
  }
  if (line.startsWith('<!--')) {
    return /-->/
  }
  if (line.startsWith('<?')) {
    return /\?>/
  }
  if (line.startsWith('<![CDATA[')) {
    return /\]\]>/
  }
  if (/^<![a-z]/i.test(line)) {
    return />/
  }
  // CommonMark ends a raw block on any of the four closing tags.
  if (/^<(?:pre|script|style|textarea)(?=[ \t>]|$)/i.test(line)) {
    return /<\/(?:pre|script|style|textarea)>/i
  }
  if (BLOCK_TAG.test(line) || (!inParagraph && STANDALONE_TAG.test(line))) {
    return BLANK_LINE
  }
  return undefined
}

// Return the end of the last code line in a run of potential markers. A marker inside code can
// precede a real one outside it. Scan the prefix once, even for a long stack of indented markers.
function lastCodeEnd(message: string, first: number, limit: number): number {
  const last = message.lastIndexOf('\n', limit - 1) + 1
  const lastIndent = indentWidth(message.slice(last, limit))
  // A blank line does not end raw HTML or a comment. Let the forward scan
  // consume the marker when it still belongs to one of those blocks.
  const afterBlank = isIndentedCodeBlock(message, last, lastIndent)
  if (afterBlank && !message.includes('<')) {
    return limit
  }
  if (first === last && lastIndent < 4 && !message.includes('```') && !message.includes('~~~')) {
    return 0
  }
  let codeEnd = 0
  // The backward check covers blank lines for the final marker. The forward
  // scan also knows which list, quote or HTML block each marker is in.
  let indentOrigin: 'blank' | 'block' | null = 'blank'
  let quoteDepth = 0
  // Whether a setext underline would turn the open paragraph into a heading.
  let canBeTitle = false
  let htmlEnd: RegExp | undefined
  let fences = createMarkdownFenceTracker()
  // Text columns of the open list items; a line left of one ends it, and a fence inside it.
  const itemColumns: number[] = []
  const itemColumn = (): number => itemColumns.at(-1) ?? 0
  const endItemsRightOf = (indent: number): void => {
    while (itemColumns.length > 0 && indent < itemColumns.at(-1)!) {
      itemColumns.pop()
      quoteDepth = 0
      canBeTitle = false
      fences = createMarkdownFenceTracker()
    }
  }
  // A non-code line determines whether the next indented line can start code.
  const consumeBlock = (
    content: string,
    indent: number,
    continuation: boolean,
    list: 'item' | 'ordinal' | null
  ): RegExp | undefined => {
    // Chat accepts trailing tabs but, unlike marked, rejects mixed backtick and tilde runs.
    const fenceLine = fences.insideFence
      ? (/^(`{3,}|~{3,})[ \t]*$/.exec(content)?.[1] ?? '')
      : content
    const delimiter = fences.consume(fenceLine)
    // A setext underline belongs to the same quote as its title. Keep the
    // prefix on fences so a quoted opener cannot swallow unquoted lines.
    const { depth, rest } = splitBlockquotePrefix(content)
    // A quoted paragraph can continue even though its prefix interrupted the outer one.
    const titleOpen = canBeTitle && indentOrigin === null && list !== 'item'
    const sameDepth = depth === quoteDepth
    const inParagraph = sameDepth && (continuation || titleOpen)
    const underline =
      titleOpen && sameDepth && indent >= itemColumn() && SETEXT_UNDERLINE.test(rest)
    // Plain text with fewer quote markers can continue the deeper paragraph.
    // Only an underline at the original depth can turn it into a heading.
    const lazyQuote = titleOpen && depth < quoteDepth && !interruptsParagraph(rest)
    if (!continuation && !lazyQuote) {
      quoteDepth = depth
      canBeTitle = !PARAGRAPH_OR_TABLE_BREAK.test(rest)
    } else if (list === 'ordinal') {
      // A later ordinal stays in the paragraph but prevents a setext heading.
      canBeTitle = false
    }
    const end = fences.insideFence ? undefined : htmlBlockEnd(rest, inParagraph)
    if (end) {
      canBeTitle = false
      const closed = end.test(rest)
      indentOrigin = closed ? 'block' : null
      return closed ? undefined : end
    }
    if (depth > 0 && !rest.trim()) {
      // An empty quote is still a block before an unquoted indented example.
      indentOrigin = 'block'
    } else {
      indentOrigin =
        !fences.insideFence && (delimiter || underline || HEADING_OR_BREAK_LINE.test(rest))
          ? 'block'
          : null
    }
    return undefined
  }
  for (let pos = 0; pos < limit;) {
    const end = findMarkdownLineEnd(message, pos)
    const text = message.slice(pos, end)
    // A quote or list ending also ends its HTML. Inside it even a heading or
    // fence is literal text. Comments and raw elements can span blank lines.
    if (htmlEnd) {
      const { depth, rest } = splitBlockquotePrefix(text.trimStart())
      if (depth < quoteDepth || (text.trim() && indentWidth(text) < itemColumn())) {
        htmlEnd = undefined
        indentOrigin = 'block'
      } else {
        if (htmlEnd.test(depth === quoteDepth ? rest : text)) {
          indentOrigin = htmlEnd === BLANK_LINE ? 'blank' : 'block'
          htmlEnd = undefined
        }
        pos = skipMarkdownLineBreak(message, end)
        continue
      }
    }
    if (text.trim()) {
      let indent = indentWidth(text)
      let content = text.trimStart()
      const itemPrefix = listItemPrefix(text)
      // Only an ordered list starting at 1 interrupts ordinary prose. Later numbers can still
      // start items at a list or blockquote boundary.
      const inContainer = itemColumns.length > 0 || quoteDepth > 0
      const continuation: boolean =
        indentOrigin === null &&
        !fences.insideFence &&
        !(itemPrefix && inContainer) &&
        !interruptsParagraph(content)
      if (!continuation) {
        endItemsRightOf(indent)
      }
      const item: typeof itemPrefix =
        !continuation && !fences.insideFence && indent < itemColumn() + 4 ? itemPrefix : undefined
      if (item) {
        indent = item.indent
        itemColumns.push(item.column)
        content = text.slice(item.length)
      }
      const codeIndent = indent >= itemColumn() + 4
      const indented =
        codeIndent && (pos < last ? indentOrigin !== null : afterBlank || indentOrigin === 'block')
      if (pos >= first && (fences.insideFence || indented)) {
        codeEnd = pos + text.trimEnd().length
      }
      if (item && codeIndent) {
        indentOrigin = 'block'
      } else if (!codeIndent) {
        htmlEnd = consumeBlock(
          content,
          indent,
          continuation,
          item ? 'item' : itemPrefix ? 'ordinal' : null
        )
      }
    } else {
      indentOrigin = 'blank'
    }
    pos = skipMarkdownLineBreak(message, end)
  }
  return codeEnd
}

function withoutTrailingMarker(message: string, streaming: boolean): string {
  const limit = message.trimEnd().length
  let end = limit
  const streamLastLine = streaming && !message.includes('\n', end)
  let markerStart = limit
  let indentedMarker = false
  while (end > 0) {
    const start = message.lastIndexOf('\n', end - 1) + 1
    const line = message.slice(start, end).trimEnd()
    const words = line.trimStart()
    // A partial marker is only possible on the line the model is still writing.
    const skippedMarker = markerStart < limit
    const streamingLine = !skippedMarker && streamLastLine
    const matchesMarker = streamingLine ? isGrowingMarker : isQuietBotResult
    if (matchesMarker(words) || (skippedMarker && !words)) {
      if (words) {
        markerStart = start
        indentedMarker ||= words !== line
      }
      end = start - 1
      continue
    }
    // Plain, unindented stacks outside fences need no Markdown scan.
    if (skippedMarker && (indentedMarker || message.includes('```') || message.includes('~~~'))) {
      const codeEnd = lastCodeEnd(message, markerStart, limit)
      if (codeEnd) {
        return codeEnd === limit ? message : message.slice(0, codeEnd)
      }
    }
    const cut = trailingInlineMarkerCut(line, {
      marker: BOT_QUIET_MARKER,
      streamingLine,
      matchesMarker,
      isCodeLine: () => lastCodeEnd(message, start, start + line.length) === start + line.length
    })
    if (cut !== -1) {
      return message.slice(0, start + cut)
    }
    return skippedMarker ? message.slice(0, start + line.length) : message
  }
  return markerStart < limit ? '' : message
}

/** Clean mixed replies from older bot contexts after the original reply's silence is decided. */
export function stripQuietBotMarker(message: string): string {
  if (!message.includes(BOT_QUIET_MARKER)) {
    return message
  }
  const cleaned = withoutTrailingMarker(withoutLeadingMarker(message), false)
  return cleaned.trim() && !isQuietBotResult(cleaned) ? cleaned : message
}

/** The words a bot can deliver from its reply. */
export function quietBotResultText(message: string): string {
  return isQuietBotResult(message) ? '' : stripQuietBotMarker(message)
}

export type QuietBotAnswerRow = {
  /** An assistant row in a bot's chat. */
  botAnswer: boolean
  /** Still streaming, so the marker may yet be followed by more. */
  streaming: boolean
  /** An automation's row opened the turn, which already says what ran. */
  inAutomationTurn: boolean
  /** The turn changed an item, posted or otherwise did something others see. */
  inActingTurn: boolean
}

const MARKER_DRESSING = /^[`*_]*/

/** A possible whole marker while it is still arriving. */
function isGrowingMarker(words: string): boolean {
  const bare = words.replace(MARKER_DRESSING, '')
  return bare.length > 0 && (BOT_QUIET_MARKER.startsWith(bare) || isQuietBotResult(bare))
}

/** A quiet answer that said nothing reads "Nothing to report" unless its turn acted. */
export function quietBotSaysNothingToReport(
  row: Pick<QuietBotAnswerRow, 'inAutomationTurn' | 'inActingTurn'>
): boolean {
  return !row.inAutomationTurn && !row.inActingTurn
}

/** A bot chat's answer never draws its marker; only a settled turn that said and did nothing reads
 *  "Nothing to report", and not under the automation row that opened it. */
export function quietBotAnswer(
  words: string,
  row: QuietBotAnswerRow
): { quiet: boolean; words: string; nothingToReport: boolean } {
  if (!row.botAnswer) {
    return { quiet: false, words, nothingToReport: false }
  }
  // Still streaming, the marker may be arriving or followed by more: hold back what could be it.
  if (row.streaming) {
    return {
      quiet: false,
      words: withoutTrailingMarker(withoutLeadingMarker(words), true),
      nothingToReport: false
    }
  }
  if (!isQuietBotResult(words)) {
    return { quiet: false, words: stripQuietBotMarker(words), nothingToReport: false }
  }
  return {
    quiet: true,
    words: '',
    nothingToReport: quietBotSaysNothingToReport(row)
  }
}

/** A text block with words that are not the quiet marker. */
export function isBotProseBlock(block: NativeChatBlock): boolean {
  return isTextBlock(block) && Boolean(block.text.trim()) && !isQuietBotResult(block.text)
}

/** Whether a message's text blocks are all quiet markers (matches `quietBotAnswerBlocks`). */
export function isQuietBotMessageBlocks(blocks: readonly NativeChatBlock[]): boolean {
  let sawText = false
  for (const block of blocks) {
    if (!isTextBlock(block) || !block.text.trim()) {
      continue
    }
    sawText = true
    if (!isQuietBotResult(block.text)) {
      return false
    }
  }
  return sawText
}

/** Keep block order and identity for mobile's paced prose and attachments. */
export function quietBotAnswerBlocks(
  blocks: NativeChatBlock[],
  row: QuietBotAnswerRow
): { blocks: NativeChatBlock[]; nothingToReport: boolean } {
  if (!row.botAnswer) {
    return { blocks, nothingToReport: false }
  }
  const hasText = (block: NativeChatBlock) => isTextBlock(block) && Boolean(block.text.trim())
  const hasMarker = (block: NativeChatBlock) => isTextBlock(block) && isQuietBotResult(block.text)
  const firstText = blocks.findIndex(hasText)
  if (firstText === -1) {
    return { blocks, nothingToReport: false }
  }
  const lastText = blocks.findLastIndex(hasText)
  const multiple = firstText !== lastText
  const first =
    multiple && hasMarker(blocks[firstText]!) ? blocks.findIndex(isBotProseBlock) : firstText
  if (first === -1) {
    return {
      blocks: blocks.filter((block) => !hasText(block)),
      nothingToReport: !row.streaming && quietBotSaysNothingToReport(row)
    }
  }
  const last =
    multiple && hasMarker(blocks[lastText]!) ? blocks.findLastIndex(isBotProseBlock) : lastText
  const firstBlock = blocks[first]!
  const lastBlock = blocks[last]!
  if (!isTextBlock(firstBlock) || !isTextBlock(lastBlock)) {
    return { blocks, nothingToReport: false }
  }
  const leading = first === last ? firstBlock.text : withoutLeadingMarker(firstBlock.text)
  const answer = quietBotAnswer(lastBlock.text, row)
  if (
    first === firstText &&
    last === lastText &&
    answer.words === lastBlock.text &&
    leading === firstBlock.text
  ) {
    return { blocks, nothingToReport: false }
  }
  const shown = blocks.flatMap((block, index) => {
    if ((index < first || index > last) && hasText(block)) {
      return []
    }
    const text = index === last ? answer.words : index === first ? leading : undefined
    return text === undefined || !isTextBlock(block) || text === block.text
      ? [block]
      : text
        ? [{ ...block, text }]
        : []
  })
  const hasWords = shown.some((each) => isTextBlock(each) && each.text.trim())
  if (multiple && !row.streaming && !hasWords) {
    return { blocks, nothingToReport: false }
  }
  return {
    blocks: shown,
    nothingToReport: answer.nothingToReport && !hasWords
  }
}
