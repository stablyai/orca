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
 *  between marker lines keeps the message non-quiet unless it is a bounded self-correction leak
 *  sandwiched between unquoted opening and closing markers. */
const MAX_SELF_CORRECTION_LEAK_CHARS = 600
const LEAK_OPEN = new RegExp(`^${BOT_QUIET_MARKER}(?:[^\\s_]\\S{0,15})?[ \\t]+`, 'u')
const LEAK_BLANK_LINE = /\r?\n[ \t]*\r?\n/
const LEAK_MARKDOWN_BLOCK = /(?:^|\n)[ \t]*(?:#{1,6}[ \t]|[-*+][ \t]|\d+\.[ \t]|>)/
const LEAK_GLUED_CLOSE_PUNCT = /[.!?\u3002\uff01\uff1f\u2026`'"]/
const LEAK_SENTENCE_END_PUNCT = /[.!?\u3002\uff01\uff1f\u2026][`'"*_)]*$/
const LEAK_SELF_CORRECTION_CUE =
  /\b(?:wait|oops|stop|sorry|thinking|thought|strictly|literally|output(?:ting)?|append|stray|delimiter|extra\s+characters|zero\s+(?:other|extra))\b/i

function isQuietSelfCorrectionLeak(message: string): boolean {
  const trimmed = message.trim()
  if (
    !trimmed.startsWith(BOT_QUIET_MARKER) ||
    trimmed.length > MAX_SELF_CORRECTION_LEAK_CHARS ||
    LEAK_BLANK_LINE.test(trimmed) ||
    trimmed.includes('```') ||
    trimmed.includes('~~~') ||
    LEAK_MARKDOWN_BLOCK.test(trimmed)
  ) {
    return false
  }
  const open = LEAK_OPEN.exec(trimmed)
  if (!open) {
    return false
  }
  const bodyStart = open[0].length
  const closeMarker = trimmed.lastIndexOf(BOT_QUIET_MARKER)
  if (closeMarker <= bodyStart) {
    return false
  }
  let closeStart = closeMarker
  const endsWithBacktick = trimmed.endsWith('`')
  while (closeStart > bodyStart) {
    const ch = trimmed[closeStart - 1]
    if (ch === '*' || ch === '_' || (endsWithBacktick && ch === '`')) {
      closeStart -= 1
    } else {
      break
    }
  }
  if (!ONLY_MARKER_LINES.test(trimmed.slice(closeStart))) {
    return false
  }
  const middle = trimmed.slice(bodyStart, closeStart)
  if (!middle.includes(BOT_QUIET_MARKER)) {
    return false
  }
  const beforeClose = middle.at(-1)
  if (!beforeClose) {
    return false
  }
  if (LEAK_GLUED_CLOSE_PUNCT.test(beforeClose)) {
    return true
  }
  if (beforeClose !== ' ' && beforeClose !== '\t' && beforeClose !== '\n' && beforeClose !== '\r') {
    return false
  }
  const beforeWhitespace = middle.trimEnd()
  return (
    LEAK_SENTENCE_END_PUNCT.test(beforeWhitespace) &&
    LEAK_SELF_CORRECTION_CUE.test(beforeWhitespace)
  )
}

export function isQuietBotResult(message: string): boolean {
  if (!message.includes(BOT_QUIET_MARKER)) {
    return false
  }
  return ONLY_MARKER_LINES.test(message) || isQuietSelfCorrectionLeak(message)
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

function isIndentedCodeLine(line: string): boolean {
  let col = 0
  for (let i = 0; i < line.length; i += 1) {
    const code = line.charCodeAt(i)
    if (code === 32) {
      col += 1
    } else if (code === 9) {
      col += 4 - (col % 4)
    } else {
      return false
    }
    if (col >= 4) {
      return true
    }
  }
  return false
}

// Indented code cannot interrupt a paragraph: require start of message or a blank line above the run.
function isIndentedCodeBlock(message: string, start: number, line: string): boolean {
  if (!isIndentedCodeLine(line)) {
    return false
  }
  let pos = start
  while (pos > 0) {
    const prevEnd = pos - 1
    const prevStart = message.lastIndexOf('\n', prevEnd - 1) + 1
    const prev = message.slice(prevStart, prevEnd).trimEnd()
    if (!prev) {
      return true
    }
    if (!isIndentedCodeLine(prev)) {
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
  const fences = createMarkdownFenceTracker()
  for (let pos = 0; pos < start;) {
    const end = findMarkdownLineEnd(message, pos)
    fences.consumeRange(message, pos, Math.min(end, start))
    const next = skipMarkdownLineBreak(message, end)
    if (next <= pos) {
      break
    }
    pos = next
  }
  return fences.insideFence || fences.consume(line)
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
    if (matchesMarker(words) || (skippedMarker && !words)) {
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
