const MAX_SELF_CORRECTION_LEAK_CHARS = 600
export const LEADING_BLANK_LINES = /^(?:[ \t]*\r?\n)+/
const LEAK_BLANK_LINE = /\r?\n[ \t]*\r?\n/
const LEAK_MARKDOWN_BLOCK =
  /^[ \t]*(?:#{1,6}[ \t]|[-*+][ \t]|\d+[.)][ \t]|>|=+[ \t]*\r?$|-{3,}[ \t]*\r?$|\|)/m
const LEAK_GLUED_CLOSE_PUNCT = /[.!?\u3002\uff01\uff1f\u2026`'"]/
const LEAK_SENTENCE_END_PUNCT = /[.!?\u3002\uff01\uff1f\u2026][`'"*_)]*$/
const LEAK_TRAILING_SINGLE_BREAK = /[ \t]*(?:\r?\n[ \t]*)?$/
const LEAK_SELF_INTERRUPTION_CUE =
  /\b(?:wait(?!\s+(?:for|until|on|before|to)\b)|oops|let\s+me|let's|i'm\s+(?:still\s+)?in(?:side)?\s+(?:thinking|thought)|i\s+accidentally|thinking\s+block|inside\s+(?:thinking|thought)|thought\s+(?:tag|block|already\s+ended)|my\s+(?:thought|delimiter|(?:entire\s+)?final\s+message))\b|(?:^|[\u2014\u2013\u2190-]\s*)stop(?:\b|!)|\u3092\u9032\u3081\u306a\u3044\u3067|\u3042\u3063[\u3001\uff01!]|\u3057\u307e\u3063\u305f|\u5f85\u3063\u3066/i
const LEAK_MARKER_RETRY_CUE =
  /\b(?:(?:strictly|literally)\s+(?:only\s+)?[`*_]*NO_REPLY|(?:let\s+me|let's)\s+(?:output|emit|reply\s+with|respond\s+with|write)\s+(?:(?:strictly|literally|only|just)\s+){0,2}[`*_]*NO_REPLY\b|(?:output|emit|reply\s+with|respond\s+with)\s+(?:strictly\s+|literally\s+)?(?:only|just)\s+[`*_]*NO_REPLY|(?:zero|no)\s+(?:other|extra)\s+characters?|stray\s+(?:text|tokens?|characters?)|(?:never|do\s+not|don't)\s+(?:output|append|emit|write)\s+(?![`*_]*NO_REPLY\b)(?:any|anything|extra|other|stray|more|text|characters?)\b)|(?:!\s*|[\u2014\u2013-]\s*(?:no!\s*)?)(?:only|just)\s+[`*_]*NO_REPLY\b|NO_REPLY[`*_]*(?:\u3060\u3051|\u306e\u307f)|\u3092\u9032\u3081\u306a\u3044\u3067/i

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
    LEAK_BLANK_LINE.test(trimmed) ||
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
  const body = middle.replace(LEAK_TRAILING_SINGLE_BREAK, '')
  if (
    !body ||
    body.includes('\n') ||
    body.includes('\r') ||
    !body.includes(marker) ||
    !LEAK_SELF_INTERRUPTION_CUE.test(body) ||
    !LEAK_MARKER_RETRY_CUE.test(body)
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
