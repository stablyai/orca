import { isTextBlock, type NativeChatBlock } from './native-chat/native-chat-types'

/** A bot's whole final reply can be this marker to stay silent. */
export const BOT_QUIET_MARKER = 'NO_REPLY'

const ONLY_MARKER = new RegExp(`^[\`*_]*${BOT_QUIET_MARKER}[\`*_.!]*$`)

/** A standalone marker, including the model's usual Markdown dressing. */
export function isQuietBotResult(message: string): boolean {
  return ONLY_MARKER.test(message.trim())
}

const INLINE_MARKER_START = /^NO_REPLY[ \t]+/
const INLINE_MARKER_END = /([.!?])[ \t]+NO_REPLY$/
const LEADING_MARKER_LINE = /^[`*_]*NO_REPLY[`*_.!]*[ \t]*\r?\n(?:[ \t]*\r?\n)*/

function withoutLeadingMarker(message: string): string {
  const start = message.trimStart()
  const prefix = LEADING_MARKER_LINE.exec(start) ?? INLINE_MARKER_START.exec(start)
  return prefix ? start.slice(prefix[0].length) : message
}

/** Clean mixed replies from older bot contexts after the original reply's silence is decided. */
export function stripQuietBotMarker(message: string): string {
  if (!message.includes(BOT_QUIET_MARKER)) {
    return message
  }
  const withoutStart = withoutLeadingMarker(message)
  const end = withoutStart.trimEnd()
  const lastLineStart = end.lastIndexOf('\n') + 1
  const withoutEnd =
    lastLineStart > 0 && isQuietBotResult(end.slice(lastLineStart))
      ? end.slice(0, lastLineStart).trimEnd()
      : INLINE_MARKER_END.test(end)
        ? end.replace(INLINE_MARKER_END, '$1')
        : withoutStart
  return withoutEnd.trim() && !isQuietBotResult(withoutEnd) ? withoutEnd : message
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
const MARKER_TRAILING_DRESSING = /^[`*_.!]*$/

/** Hold a possible whole marker or a trailing control line while it is still arriving. */
function withoutGrowingMarker(words: string): string {
  const trimmed = words.trimEnd()
  const lastLineStart = trimmed.lastIndexOf('\n') + 1
  const word = trimmed.slice(lastLineStart).trimStart()
  const bare = word.replace(MARKER_DRESSING, '')
  const growing =
    bare.length > 0 &&
    (BOT_QUIET_MARKER.startsWith(bare) ||
      (bare.startsWith(BOT_QUIET_MARKER) &&
        MARKER_TRAILING_DRESSING.test(bare.slice(BOT_QUIET_MARKER.length))))
  return growing ? trimmed.slice(0, lastLineStart).trimEnd() : words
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
      words: withoutGrowingMarker(withoutLeadingMarker(words)),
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

/** Keep block order and identity for mobile's paced prose and attachments. */
export function quietBotAnswerBlocks(
  blocks: NativeChatBlock[],
  row: QuietBotAnswerRow
): { blocks: NativeChatBlock[]; nothingToReport: boolean } {
  if (!row.botAnswer) {
    return { blocks, nothingToReport: false }
  }
  const hasText = (block: NativeChatBlock) => isTextBlock(block) && Boolean(block.text.trim())
  const last = blocks.findLastIndex(hasText)
  const lastBlock = blocks[last]
  if (!lastBlock || !isTextBlock(lastBlock)) {
    return { blocks, nothingToReport: false }
  }
  const first = blocks.findIndex(hasText)
  const firstBlock = blocks[first]
  const firstText =
    first !== last && firstBlock && isTextBlock(firstBlock) ? firstBlock.text : undefined
  const leading =
    firstText !== undefined
      ? isQuietBotResult(firstText)
        ? ''
        : withoutLeadingMarker(firstText)
      : undefined
  const answer = quietBotAnswer(lastBlock.text, row)
  if (answer.words === lastBlock.text && leading === firstText) {
    return { blocks, nothingToReport: false }
  }
  const shown = blocks.flatMap((block, index) => {
    const text = index === last ? answer.words : index === first ? leading : undefined
    return text === undefined || !isTextBlock(block) || text === block.text
      ? [block]
      : text
        ? [{ ...block, text }]
        : []
  })
  const hasWords = shown.some((each) => isTextBlock(each) && each.text.trim())
  if (first !== last && !row.streaming && !hasWords) {
    return { blocks, nothingToReport: false }
  }
  return {
    blocks: shown,
    nothingToReport: answer.nothingToReport && !hasWords
  }
}
