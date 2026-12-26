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

const ONE_MARKER = new RegExp(`^${MARKER_LINE}$`, 'u')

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

// Indented code needs a blank line (or the message's start) above it, and four columns past the
// text of the list item it is in.
function isIndentedCodeBlock(message: string, start: number, line: string): boolean {
  const indent = indentWidth(line)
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
      const itemPrefix = LIST_ITEM_PREFIX.exec(prev)?.[0]
      const itemColumn = itemPrefix ? columnWidth(itemPrefix) : 0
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

function isLineInCodeBlock(message: string, start: number, line: string): boolean {
  if (isIndentedCodeBlock(message, start, line)) {
    return true
  }
  if (!message.includes('```') && !message.includes('~~~')) {
    return false
  }
  let fences = createMarkdownFenceTracker()
  // Text columns of the open list items; a line left of one ends it, and a fence inside it.
  const itemColumns: number[] = []
  const endItemsRightOf = (indent: number): void => {
    while (itemColumns.length > 0 && indent < itemColumns.at(-1)!) {
      itemColumns.pop()
      fences = createMarkdownFenceTracker()
    }
  }
  for (let pos = 0; pos < start;) {
    const end = findMarkdownLineEnd(message, pos)
    const text = message.slice(pos, end)
    if (text.trim()) {
      let indent = indentWidth(text)
      endItemsRightOf(indent)
      let content = text.trimStart()
      const itemPrefix =
        !fences.insideFence && indent < (itemColumns.at(-1) ?? 0) + 4
          ? LIST_ITEM_PREFIX.exec(text)?.[0]
          : undefined
      if (itemPrefix) {
        indent = columnWidth(itemPrefix)
        itemColumns.push(indent)
        content = text.slice(itemPrefix.length)
      }
      if (indent < (itemColumns.at(-1) ?? 0) + 4) {
        fences.consume(content)
      }
    }
    pos = skipMarkdownLineBreak(message, end)
  }
  endItemsRightOf(indentWidth(line))
  return fences.insideFence
}

function withoutTrailingMarker(message: string, streaming: boolean): string {
  let end = message.trimEnd().length
  const streamLastLine = streaming && !message.includes('\n', end)
  let skippedMarker = false
  while (end > 0) {
    const start = message.lastIndexOf('\n', end - 1) + 1
    const line = message.slice(start, end).trimEnd()
    const words = line.trimStart()
    // A partial marker is only possible on the line the model is still writing.
    const streamingLine = !skippedMarker && streamLastLine
    const matchesMarker = streamingLine ? isGrowingMarker : isQuietBotResult
    // With no words above it the marker is the whole reply, so silent rather than code.
    if (
      (matchesMarker(words) &&
        (skippedMarker ||
          !message.slice(0, start).trim() ||
          !isLineInCodeBlock(message, start, line))) ||
      (skippedMarker && !words)
    ) {
      skippedMarker = true
      end = start - 1
      continue
    }
    const cut = trailingInlineMarkerCut(line, {
      marker: BOT_QUIET_MARKER,
      streamingLine,
      matchesMarker,
      isCodeLine: () => isLineInCodeBlock(message, start, line)
    })
    if (cut !== -1) {
      return message.slice(0, start + cut)
    }
    return skippedMarker ? message.slice(0, start + line.length) : message
  }
  return skippedMarker ? '' : message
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

/** Longer than a marker gets in practice, so a longer reply is ruled out unread. */
const MAX_DRESSED_MARKER = 64

/** Whether a reply still streaming may end as exactly one marker. */
function mayBecomeQuiet(words: string): boolean {
  if (words.length > MAX_DRESSED_MARKER) {
    return false
  }
  const bare = words.trim().replace(MARKER_DRESSING, '')
  return BOT_QUIET_MARKER.startsWith(bare) || ONE_MARKER.test(bare)
}

/** A bot chat's answer never draws its marker; only a settled turn that said and did nothing reads
 *  "Nothing to report", and not under the automation row that opened it. */
export function quietBotAnswer(
  words: string,
  row: QuietBotAnswerRow
): { quiet: boolean; words: string; nothingToReport: boolean } {
  // Any chat hides a silent turn once it settles, so what may be its marker doesn't draw first.
  if (row.streaming && mayBecomeQuiet(words)) {
    return { quiet: false, words: '', nothingToReport: false }
  }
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

/** Whether nothing of a streaming reply draws yet: all its words may still become the marker. */
export function isHeldQuietReply(blocks: readonly NativeChatBlock[], botAnswer: boolean): boolean {
  let length = 0
  for (const block of blocks) {
    length += isTextBlock(block) ? block.text.length : Infinity
    if (length > MAX_DRESSED_MARKER) {
      return false
    }
  }
  const row = { botAnswer, streaming: true, inAutomationTurn: false, inActingTurn: false }
  return quietBotAnswerBlocks([...blocks], row).blocks.every(
    (block) => isTextBlock(block) && !block.text.trim()
  )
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
    const hasWords = (block: NativeChatBlock) =>
      isTextBlock(block) && (block.text.length > MAX_DRESSED_MARKER || block.text.trim() !== '')
    const held = row.streaming ? blocks.find(hasWords) : undefined
    const isWhole =
      held &&
      isTextBlock(held) &&
      mayBecomeQuiet(held.text) &&
      blocks.every((block) => block === held || !hasWords(block))
    return {
      blocks: isWhole ? blocks.filter((block) => block !== held) : blocks,
      nothingToReport: false
    }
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
