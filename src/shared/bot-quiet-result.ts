import { trailingInlineMarkerCut } from './bot-quiet-inline-marker'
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

const LIST_ITEM_PREFIX = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+/

function columnWidth(prefix: string): number {
  let col = 0
  for (let i = 0; i < prefix.length; i += 1) {
    col += prefix.charCodeAt(i) === 9 ? 4 - (col % 4) : 1
  }
  return col
}

const indentWidth = (line: string): number => columnWidth(/^[ \t]*/.exec(line)![0])

const ATX_HEADING = /^#{1,6}(?:[ \t]|$)/
const hasFence = (text: string): boolean => text.includes('```') || text.includes('~~~')

// Return the end of the last code line in a run of potential markers. A marker inside code can
// precede a real one outside it. Scan the prefix once, even for a long stack of indented markers.
function lastCodeEnd(message: string, first: number, limit: number): number {
  let codeEnd = 0
  let canStartIndentedCode = true
  let fences = createMarkdownFenceTracker()
  // Text columns of the open list items; a line left of one ends it, and a fence inside it.
  const itemColumns: number[] = []
  const endItemsRightOf = (indent: number): void => {
    while (itemColumns.length > 0 && indent < itemColumns.at(-1)!) {
      itemColumns.pop()
      fences = createMarkdownFenceTracker()
    }
  }
  for (let pos = 0; pos < limit;) {
    const end = findMarkdownLineEnd(message, pos)
    const text = message.slice(pos, end)
    if (text.trim()) {
      let indent = indentWidth(text)
      let content = text.trimStart()
      const itemPrefix = fences.insideFence ? undefined : LIST_ITEM_PREFIX.exec(text)?.[0]
      // A less-indented continuation of a list paragraph still belongs to that item.
      if (
        canStartIndentedCode ||
        fences.insideFence ||
        itemPrefix ||
        ATX_HEADING.test(content) ||
        content.startsWith('```') ||
        content.startsWith('~~~')
      ) {
        endItemsRightOf(indent)
      }
      if (itemPrefix && indent < (itemColumns.at(-1) ?? 0) + 4) {
        indent = columnWidth(itemPrefix)
        itemColumns.push(indent)
        content = text.slice(itemPrefix.length)
      }
      const codeIndent = indent >= (itemColumns.at(-1) ?? 0) + 4
      // Indented code can follow a completed block, but cannot interrupt a paragraph.
      const indented: boolean = codeIndent && canStartIndentedCode
      if (pos >= first && (fences.insideFence || indented)) {
        codeEnd = pos + text.trimEnd().length
      }
      const delimiter = !codeIndent && fences.consume(content)
      canStartIndentedCode =
        !fences.insideFence && (indented || delimiter || (!codeIndent && ATX_HEADING.test(content)))
    } else {
      canStartIndentedCode = true
    }
    pos = skipMarkdownLineBreak(message, end)
  }
  return codeEnd
}

function withoutTrailingMarker(message: string, streaming: boolean): string {
  const limit = message.trimEnd().length
  let end = limit
  // Index lone CR like the Markdown scanner. Keep offsets and slices in the original message.
  const lines = message.includes('\r') ? message.replace(/\r(?!\n)/g, '\n') : message
  const streamLastLine = streaming && !lines.includes('\n', end)
  let markerStart = limit
  let indentedMarker = false
  while (end > 0) {
    const start = lines.lastIndexOf('\n', end - 1) + 1
    const line = message.slice(start, end).trimEnd()
    const words = line.trimStart()
    // A partial marker is only possible on the line the model is still writing.
    const skippedMarker = markerStart < limit
    const streamingLine = !skippedMarker && streamLastLine
    const matchesMarker = streamingLine ? isGrowingMarker : isQuietBotResult
    if (matchesMarker(words) || (skippedMarker && !words)) {
      if (words) {
        markerStart = start
        indentedMarker ||= indentWidth(line) >= 4
      }
      end = start - 1
      continue
    }
    // Plain, unindented stacks outside fences need no Markdown scan.
    if (skippedMarker && (indentedMarker || hasFence(message))) {
      const codeEnd = lastCodeEnd(message, markerStart, limit)
      if (codeEnd) {
        return codeEnd === limit ? message : message.slice(0, codeEnd)
      }
    }
    const cut = trailingInlineMarkerCut(line, {
      marker: BOT_QUIET_MARKER,
      streamingLine,
      matchesMarker,
      isCodeLine: () =>
        (indentWidth(line) >= 4 || hasFence(message)) &&
        lastCodeEnd(message, start, start + line.length) > 0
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
