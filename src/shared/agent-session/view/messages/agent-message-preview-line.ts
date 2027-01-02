import { isGitHubCalloutMarker } from '../../../markdown/github-callout-marker-line'
import { createMarkdownFenceTracker } from '../../../markdown/markdown-fence-scanner'
import { replaceInlineCodeSpans } from '../../../markdown/markdown-inline-code-spans'
import { sliceAtGraphemeCodeUnitLimit } from '../../../text/surrogate-safe-text-slice'

/** Longer lines are cut: the row truncates far sooner, and the whole line is its button's name. */
const PREVIEW_MAX_CHARS = 200
// Code spans stand aside as numbered placeholders while marks are stripped, so their text stays as written.
const OPEN = String.fromCharCode(1)
const CLOSE = String.fromCharCode(2)
const PLACEHOLDER = new RegExp(`${OPEN}(\\d+)${CLOSE}`, 'g')
const DELIMITERS = new RegExp(`[${OPEN}${CLOSE}]`, 'g')
// Quote marks come off first: a quoted line can carry its own list or heading mark.
const LEADING_QUOTE_MARKS = /^(?:>+\s+)+/
const LEADING_LIST_OR_HEADING_MARK = /^(?:#{1,6}|[-*+]|\d+[.)])\s+/
// Single emphasis, as in *Done.* or *`x`*, but not a lone star such as 5 * 3. A closing mark never
// follows a space, a path separator or an opening bracket, as in cache/* and COUNT(*), and an
// opening mark never follows a backslash, as in C:\logs\*app.*
const SINGLE_STAR_EMPHASIS = new RegExp(
  String.raw`(^|[^\w*\\])\*(?=[\p{L}\p{N}${OPEN}])([^*]*?[^\s*/\\\p{Ps}])\*(?![\w*])`,
  'gu'
)
// Single underscore emphasis, as in _Done_, but not the underscores inside names such as term_0.
const SINGLE_UNDERSCORE_EMPHASIS = new RegExp(
  String.raw`(^|[^\p{L}\p{N}_\\])_(?=[\p{L}\p{N}${OPEN}])([^_]*?[^\s_/\\\p{Ps}])_(?![\p{L}\p{N}_])`,
  'gu'
)

type AgentMessagePreviewLine = {
  /** The first line with words, as plain text; an alert's marker only when nothing
   *  else has words; empty when the message has none outside code. */
  line: string
  /** Whether the message holds anything the line leaves out: more lines, markup, a link's address. */
  more: boolean
  /** The first line of code, when nothing outside code has words. */
  code?: string
}

/** A message between agents as its folded row shows it: the first line with words, Markdown marks
 *  dropped, on one line. */
export function agentMessagePreviewLine(text: string): AgentMessagePreviewLine {
  const whole = text.trim()
  const fences = createMarkdownFenceTracker()
  const lines = whole.split(/\r?\n/)
  let alertMarker = ''
  let code = ''
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim()
    if (fences.consume(line)) {
      continue
    }
    if (fences.insideFence) {
      code ||= cutAtGrapheme(line, PREVIEW_MAX_CHARS)
      continue
    }
    const plain = plainMarkdownLine(line)
    if (isGitHubCalloutMarker(lines, index)) {
      alertMarker ||= plain
      continue
    }
    if (/[\p{L}\p{N}]/u.test(plain)) {
      const cut = cutAtGrapheme(plain, PREVIEW_MAX_CHARS)
      // A bare web address is a link only in the open message, so the row must open to reach it.
      const bareAddress = /(?:https?:\/\/|www\.)\S/.test(plain)
      return { line: cut, more: cut !== whole || bareAddress }
    }
  }
  return { line: alertMarker, more: whole.length > 0, code }
}

/** How an answer starts: its first line with words, else its first line of code. */
export function answerPreviewLine(answer: string): string {
  const { line, code = '' } = agentMessagePreviewLine(answer)
  return line || code
}

function plainMarkdownLine(line: string): string {
  const spans: string[] = []
  const masked = replaceInlineCodeSpans(
    line.replace(DELIMITERS, ''),
    (code) => `${OPEN}${spans.push(code) - 1}${CLOSE}`
  )
  const unmarked = masked
    .replace(LEADING_QUOTE_MARKS, '')
    .replace(LEADING_LIST_OR_HEADING_MARK, '')
    .replace(/^\[[ xX]\]\s+/, '')
    // Images and links keep their words; their addresses (which may hold parentheses) stay in
    // the open message.
    .replace(/!?\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
    // Only marks paired around words, so globs such as src/**/*.ts and *.ts,*.js keep their stars.
    .replace(/(\*\*|~~)(?=[^\s*/])(.+?)(?<=[^\s*/])\1/g, '$2')
    // The body never spans another __, so a refused close cannot rescan the rest of the line.
    .replace(
      /(?<![\p{L}\p{N}_])__(?=[^\s*/])((?:(?!__).)+?)(?<=[^\s*/])__(?!_*[\p{L}\p{N}])/gu,
      '$1'
    )
    .replace(SINGLE_STAR_EMPHASIS, '$1$2')
    .replace(SINGLE_UNDERSCORE_EMPHASIS, '$1$2')
  return unmarked
    .replace(PLACEHOLDER, (_, index: string) => spans[Number(index)] ?? '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Cuts on a grapheme boundary so a clipped emoji keeps its whole cluster and no lone surrogate. */
function cutAtGrapheme(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text
  }
  return `${sliceAtGraphemeCodeUnitLimit(text, maxChars).trimEnd()}…`
}
