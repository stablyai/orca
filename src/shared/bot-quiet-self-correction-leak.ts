const MAX_SELF_CORRECTION_LEAK_CHARS = 600
export const LEADING_BLANK_LINES = /^(?:[ \t]*\r?\n)+/
const LEAK_MARKDOWN_BLOCK =
  /^[ \t]*(?:#{1,6}[ \t]|[-*+][ \t]|\d+[.)][ \t]|>|=+[ \t]*\r?$|-{3,}[ \t]*\r?$|\|)/m
const LEAK_GLUED_CLOSE_PUNCT = /[.!?\u3002\uff01\uff1f\u2026`'"]/
const LEAK_SENTENCE_END_PUNCT = /[.!?\u3002\uff01\uff1f\u2026][`'"*_)]*$/
const LEAK_SELF_CORRECTION_CUE =
  /\b(?:wait|oops|stop|strictly|literally|thinking|thought|delimiter|stray|extra\s+characters?|zero\s+(?:other|extra)|(?:only|just)\s+[`*_]*NO_REPLY|(?:never|do\s+not|don't)\s+(?:output|append|emit|write))\b|を進めないで|NO_REPLY(?:だけ|のみ)/i

/** Bounded single-line self-correction leaked between an unquoted leading marker and a closing
 *  marker retry, excluding indented code and Markdown block forms. */
export function isQuietSelfCorrectionLeak(
  message: string,
  options: {
    marker: string
    openPattern: RegExp
    matchesMarker: (text: string) => boolean
    isIndentedCodeLine: (line: string) => boolean
  }
): boolean {
  const { marker, openPattern, matchesMarker, isIndentedCodeLine } = options
  const withoutLeadingBlanks = message.replace(LEADING_BLANK_LINES, '')
  if (isIndentedCodeLine(withoutLeadingBlanks)) {
    return false
  }
  const trimmed = withoutLeadingBlanks.trim()
  if (
    !trimmed.startsWith(marker) ||
    trimmed.length > MAX_SELF_CORRECTION_LEAK_CHARS ||
    trimmed.includes('```') ||
    trimmed.includes('~~~') ||
    LEAK_MARKDOWN_BLOCK.test(trimmed)
  ) {
    return false
  }
  const open = openPattern.exec(trimmed)
  if (!open) {
    return false
  }
  const bodyStart = open[0].length
  const closeMarker = trimmed.lastIndexOf(marker)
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
  if (!matchesMarker(trimmed.slice(closeStart))) {
    return false
  }
  const middle = trimmed.slice(bodyStart, closeStart)
  const beforeClose = middle.at(-1)
  if (!beforeClose) {
    return false
  }
  const body = middle.trimEnd()
  if (
    !body ||
    body.includes('\n') ||
    body.includes('\r') ||
    !body.includes(marker) ||
    !LEAK_SELF_CORRECTION_CUE.test(body)
  ) {
    return false
  }
  if (LEAK_GLUED_CLOSE_PUNCT.test(beforeClose)) {
    return true
  }
  if (beforeClose !== ' ' && beforeClose !== '\t' && beforeClose !== '\n' && beforeClose !== '\r') {
    return false
  }
  return LEAK_SENTENCE_END_PUNCT.test(body)
}
